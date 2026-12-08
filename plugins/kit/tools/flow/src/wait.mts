import { createHash, randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { applyDecision, decisionOf } from './decision.mts'
import { dueDrift } from './drift.mts'
import { fileHash, pathsAlias, repoRelative } from './evidence.mts'
import { mark } from './history.mts'
import { parseDecision, parseReviewDecision } from './plannotator.mts'
import { planReviewPath, releaseSessionView } from './plan-review.mts'
import { blocked, currentStage } from './responses.mts'
import { isDocumentStage } from './stages.mts'
import type { DocumentStageName } from './stages.mts'
import type { Runners } from './runners.mts'
import { ReviewUnavailable } from './runners.mts'
import { submitDraft } from './submit.mts'
import { writeState } from './store.mts'
import { loadTask, withTaskLock } from './task-access.mts'
import type { FlowResponse, Session, TaskState } from './types.mts'

export const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function waitForDecision({ root, id, timeoutMs, sleep = sleepSync, runners, now = new Date() }: { root: string; id?: string; timeoutMs: number; sleep?: (ms: number) => void; runners?: Runners; now?: Date }): FlowResponse {
  const loaded = loadTask({ root, id })
  if (!('state' in loaded)) return loaded.response

  const task = loaded.state.id
  const stage = currentStage(loaded.state)
  const pending = stage && isDocumentStage(stage) ? loaded.state.reviews?.[stage] : undefined
  if (runners?.review.wait && pending?.status === 'waiting' && (stage === 'plan' || stage === 'test-plan')) {
    try {
      const result = runners.review.wait({ cwd: root, draft: pending.draft, id: pending.jobId, timeoutMs })
      if (!result) return { result: 'pending', backgroundReview: true, task, stage, draft: pending.draft, instruction: 'Автоматическое ревью выполняется. Повторите flow wait.' }
    } catch (error) {
      if (!(error instanceof ReviewUnavailable)) throw error
      // Повторное чтение под блокировкой возвращает причину и освобождает состояние для явного повтора.
    }
    const current = loadTask({ root, id: task })
    if (!('state' in current)) return current.response
    if (current.state.reviews?.[stage]?.status !== 'waiting') return waitForDecision({ root, id: task, timeoutMs: 0, sleep })
    if (fileHash(root, pending.draft) !== pending.draftHash) {
      return withTaskLock(root, task, () => {
        const fresh = loadTask({ root, id: task })
        if (!('state' in fresh)) return fresh.response
        const review = fresh.state.reviews?.[stage]
        if (review?.status === 'waiting' && review.jobId === pending.jobId) {
          delete fresh.state.reviews?.[stage]
          writeState(root, fresh.state)
        }
        return blocked('Черновик изменился во время ревью. Повторите flow submit для новой версии.')
      })
    }
    return submitDraft({ root, cwd: root, id: task, draft: pending.draft, runners, now, reviewJobId: pending.jobId })
  }
  const session = loaded.state.session
  if (!session) return noSession()
  if (session.status === 'stale') return staleDraft()
  if (repoRelative(root, root, session.resultFile) === null) return noSession()

  const deadline = Date.now() + timeoutMs
  while (session.status !== 'closed' && !existsSync(session.resultFile)) {
    if (Date.now() >= deadline) return { result: 'pending', task, stage: session.stage, draft: session.draft }

    sleep(Math.min(500, Math.max(1, deadline - Date.now())))
  }

  return withTaskLock(root, task, () => consumeDecision(root, task, session.resultFile))
}

function noSession(): FlowResponse {
  return blocked('Показ не запускался. Сначала выполните: flow submit.')
}

function staleDraft(): FlowResponse {
  return blocked('Черновик удалён или изменён после показа в Plannotator. Повторите flow submit.')
}

function consumeDecision(root: string, id: string, resultFile: string): FlowResponse {
  const loaded = loadTask({ root, id })
  if (!('state' in loaded)) return loaded.response

  const { state } = loaded
  const session = state.session
  if (!session) return noSession()
  if (session.status === 'stale') return staleDraft()
  if (session.resultFile !== resultFile) return blocked('Сессия Plannotator сменилась. Повторите flow wait.')
  if (session.status === 'closed') {
    removeApprovedDraft(root, session)
    return approved(state, session)
  }

  let raw: string
  try {
    raw = readFileSync(session.resultFile, 'utf8')
  } catch (error) {
    return blocked(`Не удалось прочитать результат Plannotator: ${(error as Error).message}`)
  }
  const decision = session.stage === 'review' ? parseReviewDecision(raw) : parseDecision(raw)
  if (decision.kind !== 'approved' && session.status === 'open') {
    session.status = 'resolved'
    writeState(root, state)
    releaseSessionView(root, session)
  }

  if (decision.kind === 'invalid') return blocked(`Не удалось разобрать ответ Plannotator: ${decision.error ?? session.resultFile}.`)
  if (decision.kind === 'nothing-to-send') {
    return { result: 'needs-input', question: 'Plannotator вернул «нет замечаний» без решения. Документ согласован? Для согласования нужно нажать Approve.', options: ['Да, согласован', 'Нет, жду замечаний'] }
  }
  if (decision.kind === 'dismissed') return { result: 'dismissed', task: state.id, stage: session.stage }
  if (decision.kind === 'annotated') {
    markAnnotated(root, state, session)
    return { result: 'annotated', task: state.id, stage: session.stage, feedback: decision.feedback, ...(decision.annotationCount === undefined ? {} : { annotationCount: decision.annotationCount }), ...annotatedInstruction(session.stage) }
  }

  return finalize(root, state, session, decision.feedback)
}

// Замечания по более детальному документу: сначала доводим до approved именно его, верхние документы актуализируем после.
function annotatedInstruction(stage: Session['stage']): { instruction?: string } {
  if (stage !== 'test-plan' && stage !== 'plan') return { instruction: 'Исправьте замечания в том же файле, снова выполните flow submit и сразу после него flow wait: без него решение не придёт.' }

  return { instruction: `Исправьте замечания только в черновике стадии ${stage}, снова выполните flow submit и действуйте по ответу: pending — flow wait, review-handoff — задание субагенту. Не открывайте для правок спеку и тест-план: сначала нужен approved этого документа. После него flow потребует привести более ранние документы к принятым изменениям (flow sync), пользователь эти правки не проверяет.` }
}

function markAnnotated(root: string, state: TaskState, session: Session): void {
  if (!isDocumentStage(session.stage) || state.annotated?.includes(session.stage)) return

  state.annotated = [...(state.annotated ?? []), session.stage]
  writeState(root, state)
}

// Документ, получивший замечания, мог изменить то, на что опираются ранние документы: после approved их нужно актуализировать.
function requireActualization(state: TaskState, stageName: DocumentStageName): void {
  if (!state.annotated?.includes(stageName)) return

  state.annotated = state.annotated.filter(name => name !== stageName)
  if (state.annotated.length === 0) delete state.annotated
  const earlier = state.stages.slice(0, state.stages.findIndex(candidate => candidate.name === stageName))
  for (const stage of earlier) {
    if (!isDocumentStage(stage.name) || stage.evidence === undefined || stage.hash === undefined) continue
    if (state.drift?.some(entry => entry.stage === stage.name)) continue

    state.drift = [...(state.drift ?? []), { stage: stage.name, path: stage.evidence, hash: stage.hash, since: stageName }]
  }
}

function approved(state: TaskState, session: Session): FlowResponse {
  const due = dueDrift(state)
  const instruction = due.length === 0 ? undefined : `Документ согласован с замечаниями. Перепишите ${due.map(entry => `${entry.stage} (${entry.path})`).join(', ')} под принятые изменения (правьте только противоречия; пользователь эти правки не проверяет, в Plannotator их не показывайте) и выполните flow sync.`

  return { result: 'approved', task: state.id, stage: session.stage, target: session.target, ...(session.feedback ? { feedback: session.feedback } : {}), ...(instruction ? { instruction } : {}) }
}

function removeApprovedDraft(root: string, session: Session): void {
  if (repoRelative(root, root, session.draft) === null || pathsAlias(resolve(root, session.target), session.draft)) return
  if (fileHash(root, session.draft) !== session.draftHash) return
  rmSync(session.draft, { force: true })
}

function finalize(root: string, state: TaskState, session: Session, feedback?: string): FlowResponse {
  if (session.stage === 'review') return finalizeReview(root, state, session, feedback)
  const stage = state.stages.find(candidate => candidate.name === session.stage)
  if (!stage || currentStage(state) !== stage.name) return blocked(`Стадия ${session.stage} уже не ожидает согласования.`)

  const target = resolve(root, session.target)
  if (repoRelative(root, root, target) === null) return blocked(`Целевой путь вне репозитория: ${session.target}.`)
  const draft = repoRelative(root, root, session.draft)
  if (draft === null || pathsAlias(target, session.draft)) return blocked(`Недопустимый путь черновика: ${session.draft}.`)

  try {
    const bytes = existsSync(session.draft) ? readFileSync(session.draft) : null
    const hash = bytes && createHash('sha256').update(bytes).digest('hex')
    if (!bytes || hash !== session.draftHash) {
      session.status = 'stale'
      writeState(root, state)
      releaseSessionView(root, session)
      return staleDraft()
    }

    const view = session.reviewView
    if (view && (view.path !== planReviewPath(session.draft) || repoRelative(root, root, view.path) === null ||
      fileHash(root, view.path) !== view.hash)) {
      session.status = 'stale'
      writeState(root, state)
      releaseSessionView(root, session)
      return blocked('Копия плана изменена после показа в Plannotator. Повторите flow submit.')
    }

    const previous = fileHash(root, target)
    const owned = state.superseded?.some(entry => entry.path === session.target && entry.hash === previous)
    if (existsSync(target) && previous !== hash && !owned) return blocked(`Целевой файл уже существует и отличается от черновика: ${session.target}.`)

    if (previous !== hash) {
      mkdirSync(dirname(target), { recursive: true })
      const temporary = `${target}.${randomUUID()}.tmp`
      try {
        writeFileSync(temporary, bytes, { flag: 'wx' })
        if (owned) {
          if (fileHash(root, target) !== previous) return blocked(`Целевой файл изменился: ${session.target}.`)
          renameSync(temporary, target)
        } else {
          linkSync(temporary, target)
        }
      } finally {
        rmSync(temporary, { force: true })
      }
    }

    stage.status = 'done'
    stage.evidence = session.target
    stage.hash = hash
    session.status = 'closed'
    if (feedback) session.feedback = feedback
    if (state.superseded) state.superseded = state.superseded.filter(entry => entry.path !== session.target)
    requireActualization(state, stage.name as DocumentStageName)
    if (stage.name === 'diagnosis') {
      state.decision = decisionOf(bytes.toString('utf8'))
      applyDecision(state)
    }
    mark(state, 'done', stage.name)
    writeState(root, state)
    releaseSessionView(root, session)
    removeApprovedDraft(root, session)

    return approved(state, session)
  } catch (error) {
    return blocked(`Не удалось сохранить согласование стадии ${stage.name}: ${(error as Error).message}`)
  }
}

function finalizeReview(root: string, state: TaskState, session: Session, feedback?: string): FlowResponse {
  const stage = state.stages.find(candidate => candidate.name === 'review')
  if (!stage || currentStage(state) !== 'review') return blocked('Стадия review уже не ожидает ревью кода.')

  stage.status = 'done'
  stage.evidence = session.target
  session.status = 'closed'
  if (feedback) session.feedback = feedback
  mark(state, 'done', stage.name)
  writeState(root, state)

  return approved(state, session)
}
