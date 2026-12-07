import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileHash, pathsAlias, repoRelative } from './evidence.mts'
import { syncBlock } from './drift.mts'
import { draftPath, targetPath } from './paths.mts'
import { IMPLEMENTATION_LABEL, planReviewPath, releasePlanReview, writePlanReview } from './plan-review.mts'
import { reviewDraft } from './review.mts'
import { blocked, currentStage } from './responses.mts'
import type { Runners } from './runners.mts'
import { isDocumentStage } from './stages.mts'
import { writeState } from './store.mts'
import { loadTask, withTaskLock } from './task-access.mts'
import { validateDraft } from './validate.mts'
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
  const loaded = loadTask({ root, id })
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

  const checked = validateDraft({ root, id: state.id, draft, cwd })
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

  const reviewedHash = stage === 'plan' || stage === 'test-plan' ? fileHash(root, draftFile) : null
  let review: ReviewSummary | undefined
  if (stage === 'test-plan' || stage === 'plan') {
    const reviewed = reviewDraft(root, state, stage, draftFile, runners.review)
    if ('response' in reviewed) return reviewed.response
    review = reviewed.summary
  }
  // План сверяется ниже по копии для согласования.
  if (review && stage === 'test-plan' && fileHash(root, draftFile) !== reviewedHash) {
    delete state.reviews?.[stage]
    writeState(root, state)
    return blocked('Черновик изменён во время автоматического ревью. Повторите flow submit.')
  }

  const resultFile = join(root, 'tmp', 'flow-results', `${state.id}.${stage}.${randomUUID()}.json`)
  if (repoRelative(root, root, resultFile) === null) return blocked(`Путь результата вне репозитория: ${resultFile}.`)
  let view: ReturnType<typeof writePlanReview> | undefined
  try {
    if (stage === 'plan') {
      const path = planReviewPath(draftFile)
      if (repoRelative(root, root, path) === null || pathsAlias(targetFile, path)) {
        return blocked(`Недопустимый путь копии для согласования: ${path}.`)
      }
      view = writePlanReview(draftFile, [IMPLEMENTATION_LABEL])
      if (view.draftHash !== reviewedHash) {
        releasePlanReview(view.path, view.reviewHash)
        return blocked('План изменён во время автоматического ревью. Повторите flow submit.')
      }
    }

    const draftHash = view?.draftHash ?? fileHash(root, draftFile)
    if (draftHash === null) return blocked(`Черновик не найден: ${draftFile}.`)

    mkdirSync(dirname(resultFile), { recursive: true })
    const reviewView = view ? { path: view.path, hash: view.reviewHash } : undefined
    state.session = { stage, draft: draftFile, ...(reviewView ? { reviewView } : {}), target, resultFile, draftHash, status: 'open', startedAt: now.toISOString() }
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
    state.session = { stage: 'review', draft: '', target, resultFile, draftHash: '', status: 'open', startedAt: now.toISOString() }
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
