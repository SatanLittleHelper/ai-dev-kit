import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileHash, pathsAlias, repoRelative } from './evidence.mts'
import { syncBlock } from './drift.mts'
import { documentPolicy, isReviewedStage } from './document-policy.mts'
import { finalizeDocument } from './document-finalization.mts'
import { draftPath, targetPath } from './paths.mts'
import { IMPLEMENTATION_LABEL, planReviewPath, releasePlanReview, selectPlanBlocks, writePlanReview } from './plan-review.mts'
import { disagreementNote, reviewDraft } from './review.mts'
import { recordDisagreement } from './disagreements.mts'
import { blocked, currentStage } from './responses.mts'
import type { Runners } from './runners.mts'
import { isDocumentStage } from './stages.mts'
import { writeState } from './store.mts'
import { loadTask, selectTask, withTaskLock } from './task-access.mts'
import { validateDraftLocked } from './validate.mts'
import type { FlowResponse, ReviewSummary, Session, TaskState } from './types.mts'

interface SubmitOptions {
  root: string
  cwd: string
  id?: string
  draft?: string
  runners: Runners
  now: Date
  agent?: string
  reviewJobId?: string
}

const WAIT_HINT = 'Показ открыт в Plannotator. Выполните flow wait: решение пользователя приходит только через него.'

export function submitDraft(options: SubmitOptions): FlowResponse {
  const { root, id } = options
  const loaded = selectTask({ root, id })
  if (!('state' in loaded)) return loaded.response

  const task = loaded.state.id
  return withTaskLock(root, task, () => submit({ ...options, id: task }))
}

function submit({ root, cwd, id, draft, runners, now, agent, reviewJobId }: SubmitOptions & { id: string }): FlowResponse {
  const loaded = loadTask({ root, id })
  if (!('state' in loaded)) return loaded.response

  const { state } = loaded
  if (reviewJobId) {
    const stage = currentStage(state)
    const pending = stage && isDocumentStage(stage) ? state.reviews?.[stage] : undefined
    if (pending?.status !== 'waiting' || pending.jobId !== reviewJobId) return blocked('Итерация ревью уже обработана или заменена.')
  }
  if (agent) state.agent = agent
  const unsynced = syncBlock(state)
  if (unsynced) return unsynced
  const session = state.session
  if (session?.status === 'open' && session.stage === currentStage(state)) {
    return { result: 'pending', task: state.id, stage: session.stage, draft: session.draft, instruction: WAIT_HINT }
  }

  if (currentStage(state) === 'review') return submitCodeReview({ root, state, runners, now, previous: session })

  const checked = validateDraftLocked({ root, id: state.id, draft, cwd })
  if (!('valid' in checked)) return checked

  const stage = checked.stage
  const rel = draft ? repoRelative(root, cwd, draft) : null
  const draftFile = rel === null ? draftPath(root, state, stage) : resolve(root, rel)

  const target = targetPath(state, stage, now)
  const targetFile = resolve(root, target)
  if (pathsAlias(targetFile, draftFile)) {
    return blocked('Черновик и целевой документ должны быть разными файлами.')
  }
  if (repoRelative(root, root, target) === null) return blocked(`Целевой путь вне репозитория: ${target}.`)

  const sameManualStage = session?.stage === stage
  let skipPlannotator = false
  let skipDocReview = false
  let humanLoop = false
  if (isReviewedStage(stage)) {
    let policy
    try {
      policy = documentPolicy(root, stage)
    } catch (error) {
      return blocked(`Не удалось прочитать настройки документов: ${(error as Error).message}`)
    }
    // Открытая или отклонённая ручная сессия продолжает ручной маршрут; незавершённое фоновое ревью не отменяется настройкой.
    skipPlannotator = policy.skipPlannotator && !sameManualStage
    if (!reviewJobId && state.reviews?.[stage]?.status !== 'waiting') {
      skipDocReview = policy.skipDocReview
      // Ревью не перезапускается до approved: человек в цикле (annotated) либо ревью уже сошлось (done).
      const alreadyConverged = state.reviews?.[stage]?.status === 'done'
      humanLoop = !skipDocReview && ((state.annotated?.includes(stage) ?? false) || alreadyConverged)
    }
  }

  return submitDocument({ root, state, stage, draftFile, targetFile, target, runners, now, session, skipPlannotator, skipDocReview: skipDocReview || humanLoop, docReviewSkipped: skipDocReview })
}

interface DocumentFlow {
  root: string
  state: TaskState
  stage: 'spec' | 'test-plan' | 'plan' | 'diagnosis'
  draftFile: string
  target: string
  targetFile: string
  runners: Runners
  now: Date
  session?: Session
  skipPlannotator: boolean
  skipDocReview: boolean
  // Пропуск по настройке documents.skipDocReview (в отличие от человеческого цикла) помечает закрытие стадии docReviewSkipped.
  docReviewSkipped: boolean
}

function submitDocument({ root, state, stage, draftFile, target, targetFile, runners, now, session, skipPlannotator, skipDocReview, docReviewSkipped }: DocumentFlow): FlowResponse {
  const reviewedHash = isReviewedStage(stage) && !skipDocReview ? fileHash(root, draftFile) : null
  let review: ReviewSummary | undefined
  let technicalMarkup = false
  if (isReviewedStage(stage) && !skipDocReview) {
    const reviewed = reviewDraft(root, state, stage, draftFile, runners.review, skipPlannotator)
    if ('response' in reviewed) return reviewed.response
    review = reviewed.summary
    technicalMarkup = reviewed.technicalMarkup === true
    // Хеш сверяется сразу после ревью: за время ревью проверенная версия не должна измениться.
    if (fileHash(root, draftFile) !== reviewedHash) {
      delete state.reviews?.[stage]
      writeState(root, state)
      return blocked('Черновик изменён во время автоматического ревью. Повторите flow submit.')
    }
  }

  // Автоматическая ветка: сохранение полных байтов проверенного черновика, сессия не создаётся.
  // Исправление границ меняет показанную выборку: такой план всегда уходит человеку целиком, даже при skipPlannotator.
  if (skipPlannotator && !technicalMarkup) {
    if (stage === 'plan') {
      try {
        selectPlanBlocks(readFileSync(draftFile, 'utf8'), [IMPLEMENTATION_LABEL])
      } catch (error) {
        return blocked(`План не прошёл проверку разметки: ${(error as Error).message}`)
      }
    }
    const draftHash = reviewedHash ?? fileHash(root, draftFile)
    if (draftHash === null) return blocked(`Черновик не найден: ${draftFile}.`)
    // Исчерпанное ревью закрывается блоком «Не сошлись»: разногласие запоминается, чтобы сообщить его человеку на следующем шаге с ним.
    const note = isReviewedStage(stage) && state.reviews?.[stage]?.status === 'exhausted'
      ? disagreementNote(readFileSync(draftFile, 'utf8'), stage) : undefined
    const before = state.disagreements
    if (note !== undefined && isReviewedStage(stage)) recordDisagreement(state, { stage, target, note })
    const closed = finalizeDocument(root, state, {
      stage, draft: draftFile, draftHash, target,
      ...(docReviewSkipped ? { docReviewSkipped: true as const } : {}),
    })
    if (closed.result !== 'approved') {
      if (before) state.disagreements = before
      else delete state.disagreements
      return closed
    }
    if (note === undefined) return closed
    const tell = 'Документ закрыт без показа человеку, с неснятыми замечаниями ревью («Не сошлись»): сообщите о них пользователю на ближайшем шаге, где он подключён.'
    return { ...closed, disagreement: true, instruction: [closed.instruction, tell].filter(Boolean).join(' ') }
  }

  const resultFile = join(root, 'tmp', 'flow-results', `${state.id}.${stage}.${randomUUID()}.json`)
  if (repoRelative(root, root, resultFile) === null) return blocked(`Путь результата вне репозитория: ${resultFile}.`)
  let view: ReturnType<typeof writePlanReview> | undefined
  try {
    if (stage === 'plan') {
      const path = planReviewPath(draftFile)
      if (repoRelative(root, root, path) === null || pathsAlias(resolve(root, target), path)) {
        return blocked(`Недопустимый путь копии для согласования: ${path}.`)
      }
      view = writePlanReview(draftFile, [IMPLEMENTATION_LABEL], { full: technicalMarkup })
      if (reviewedHash !== null && view.draftHash !== reviewedHash) {
        releasePlanReview(view.path, view.reviewHash)
        return blocked('План изменён во время автоматического ревью. Повторите flow submit.')
      }
    }

    const draftHash = view?.draftHash ?? fileHash(root, draftFile)
    if (draftHash === null) return blocked(`Черновик не найден: ${draftFile}.`)

    mkdirSync(dirname(resultFile), { recursive: true })
    const reviewView = view ? { path: view.path, hash: view.reviewHash } : undefined
    const basis = state.stages.filter(item => item.hash && item.evidence).map(item => ({ path: item.evidence!, hash: fileHash(root, item.evidence!) }))
    state.session = { sessionId: randomUUID(), stage, draft: draftFile, ...(reviewView ? { reviewView } : {}), target, resultFile, draftHash, basis, status: 'open', startedAt: now.toISOString(), ...(docReviewSkipped ? { docReviewSkipped: true as const } : {}) }
    writeState(root, state)
    try {
      runners.plannotator.start({ draft: view?.path ?? draftFile, resultFile, cwd: root })
    } catch (error) {
      if (session) state.session = session
      else delete state.session
      writeState(root, state)
      throw error
    }
  } catch (error) {
    if (view) releasePlanReview(view.path, view.reviewHash)
    return blocked(`Не удалось запустить показ в Plannotator: ${(error as Error).message}`)
  }
  if (session && repoRelative(root, root, session.resultFile) !== null) rmSync(session.resultFile, { force: true })

  return { result: 'pending', task: state.id, stage, draft: draftFile, ...(review ? { review } : {}), instruction: WAIT_HINT }
}

function submitCodeReview({ root, state, runners, now, previous }: { root: string; state: TaskState; runners: Runners; now: Date; previous?: Session }): FlowResponse {
  const resultFile = join(root, 'tmp', 'flow-results', `${state.id}.review.${randomUUID()}.json`)
  if (repoRelative(root, root, resultFile) === null) return blocked(`Путь результата вне репозитория: ${resultFile}.`)
  const target = repoRelative(root, root, resultFile) as string

  try {
    mkdirSync(dirname(resultFile), { recursive: true })
    state.session = { sessionId: randomUUID(), stage: 'review', draft: '', target, resultFile, draftHash: '', status: 'open', startedAt: now.toISOString() }
    writeState(root, state)
    try {
      runners.plannotator.startReview({ resultFile, cwd: root })
    } catch (error) {
      if (previous) state.session = previous
      else delete state.session
      writeState(root, state)
      throw error
    }
    if (previous && repoRelative(root, root, previous.resultFile) !== null) rmSync(previous.resultFile, { force: true })
  } catch (error) {
    return blocked(`Не удалось запустить ревью кода в Plannotator: ${(error as Error).message}`)
  }

  return { result: 'pending', task: state.id, stage: 'review', draft: '', instruction: WAIT_HINT }
}
