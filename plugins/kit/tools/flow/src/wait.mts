import { existsSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { approved, finalizeDocument, removeApprovedDraft, staleDraft } from './document-finalization.mts'
import { fileHash, repoRelative } from './evidence.mts'
import { syncBlock } from './drift.mts'
import { mark } from './history.mts'
import { parseDecision, parseReviewDecision } from './plannotator.mts'
import { releaseSessionView } from './plan-review.mts'
import { blocked, currentStage } from './responses.mts'
import { isDocumentStage } from './stages.mts'
import type { DocumentStageName } from './stages.mts'
import type { Runners } from './runners.mts'
import { ReviewUnavailable } from './runners.mts'
import { submitDraft } from './submit.mts'
import { readState, writeState } from './store.mts'
import { loadTask, loadTaskLocked, withTaskLock } from './task-access.mts'
import { claim, clearAwaiting, readAwaiting, sleepSync, systemProbe, waitTarget, writeAwaiting } from './waiting.mts'
import type { Awaiting, Lease, Probe } from './waiting.mts'
import type { FlowResponse, ReviewProgress, Session, TaskState } from './types.mts'

const POLL_MS = 500
// Вложенный sidecar ждёт короткими порциями: между ними проверяются родитель и показ, а потомок не переживает порцию.
const REVIEW_SLICE_MS = 5000
// Состояние показа перечитывается каждые STATE_CHECK_EVERY опросов (раз в 2 секунды).
const STATE_CHECK_EVERY = 4
const INTERRUPTED = 'Ожидание прервано: родитель завершился или показ закрыт либо заменён. Выполните flow status и действуйте по состоянию задачи.'

export interface WaitOptions {
  root: string
  id?: string
  // Не задан — ожидание без предела.
  timeoutMs?: number
  sleep?: (ms: number) => void
  runners?: Runners
  now?: Date
  probe?: Probe
  parentPid?: () => number
  time?: () => number
  // Тестовый шов: вызывается сразу после submitDraft перехода, до смены цели маркера.
  afterSubmit?: () => void
}

interface Context {
  root: string
  task: string
  deadline: number
  sleep: (ms: number) => void
  runners?: Runners
  now: Date
  time: () => number
  parentPid: () => number
  afterSubmit?: () => void
  startParent: number
  lease?: Lease
  reported: Awaiting | null
}

export function waitForDecision(options: WaitOptions): FlowResponse {
  const { root, runners, now = new Date(), sleep = sleepSync, probe = systemProbe, parentPid = () => process.ppid, time = Date.now, afterSubmit } = options
  const loaded = loadTaskLocked({ root, id: options.id })
  if (!('state' in loaded)) return loaded.response

  const task = loaded.state.id
  // Разовая проверка (--timeout 0) маркер не занимает: она не ждёт и не должна отказывать из-за живого ожидания.
  const target = options.timeoutMs === 0 ? null : waitTarget(loaded.state)
  let lease: Lease | undefined
  if (target) {
    let claimed
    try {
      claimed = claim(root, task, target, probe)
    } catch (error) {
      return blocked((error as Error).message)
    }
    if (!claimed.ok) return blocked(`Ожидание уже идёт (pid ${claimed.pid}): дождитесь его результата и не запускайте flow wait повторно.`)
    lease = claimed.lease
  }

  const reported = readAwaiting(root, task)
  clearAwaiting(root, task)
  const deadline = options.timeoutMs === undefined ? Infinity : time() + options.timeoutMs
  try {
    return waitLoop({ root, task, deadline, sleep, runners, now, time, parentPid, afterSubmit, startParent: parentPid(), lease, reported })
  } finally {
    lease?.release()
  }
}

function waitLoop(ctx: Context): FlowResponse {
  while (true) {
    const loaded = loadTaskLocked({ root: ctx.root, id: ctx.task })
    if (!('state' in loaded)) return loaded.response

    const { state } = loaded
    const stage = currentStage(state)
    const pending = stage && isDocumentStage(stage) ? state.reviews?.[stage] : undefined
    if (ctx.runners?.review.wait && pending?.status === 'waiting' && (stage === 'plan' || stage === 'test-plan' || stage === 'spec')) {
      const step = reviewStep(ctx, stage, pending)
      if (step !== 'continue') return step
      continue
    }

    return showStep(ctx, state)
  }
}

const parentLost = (ctx: Context): boolean => ctx.parentPid() !== ctx.startParent

function reviewStep(ctx: Context, stage: DocumentStageName, pending: Extract<ReviewProgress, { status: 'waiting' }>): FlowResponse | 'continue' {
  if (parentLost(ctx)) return blocked(INTERRUPTED)

  let result
  try {
    const slice = Math.min(REVIEW_SLICE_MS, Math.max(0, ctx.deadline - ctx.time()))
    result = ctx.runners!.review.wait!({ cwd: ctx.root, draft: pending.draft, id: pending.jobId, timeoutMs: slice })
  } catch (error) {
    if (!(error instanceof ReviewUnavailable)) throw error
    return finishReview(ctx, stage, pending)
  }

  if (result && !('pending' in result)) return finishReview(ctx, stage, pending)

  if (result) {
    const already = ctx.reported?.job === pending.jobId && ctx.reported.period === result.period
    if (!already) {
      writeAwaiting(ctx.root, ctx.task, { job: pending.jobId, period: result.period ?? 0 })
      return { result: 'pending', backgroundReview: true, task: ctx.task, stage, draft: pending.draft, instruction: `Автоматическое ревью выполняется. ${result.instruction} После решения пользователя повторите flow wait.` }
    }
  }

  if (ctx.time() >= ctx.deadline) return { result: 'pending', backgroundReview: true, task: ctx.task, stage, draft: pending.draft, instruction: 'Автоматическое ревью выполняется. Повторите flow wait.' }

  return 'continue'
}

// Задание ревью завершилось: разбираем итерацию тем же submit, что и раньше; открытый показ не возвращаем агенту, а ждём в этом же вызове.
function finishReview(ctx: Context, stage: DocumentStageName, pending: Extract<ReviewProgress, { status: 'waiting' }>): FlowResponse | 'continue' {
  const current = loadTaskLocked({ root: ctx.root, id: ctx.task })
  if (!('state' in current)) return current.response
  if (current.state.reviews?.[stage]?.status !== 'waiting') return 'continue'

  if (fileHash(ctx.root, pending.draft) !== pending.draftHash) {
    return withTaskLock(ctx.root, ctx.task, () => {
      const fresh = loadTask({ root: ctx.root, id: ctx.task })
      if (!('state' in fresh)) return fresh.response
      const review = fresh.state.reviews?.[stage]
      if (review?.status === 'waiting' && review.jobId === pending.jobId) {
        delete fresh.state.reviews?.[stage]
        writeState(ctx.root, fresh.state)
      }
      return blocked('Черновик изменился во время ревью. Повторите flow submit для новой версии.')
    })
  }

  // Окно перехода: submitDraft публикует новое состояние (показ), цель маркера меняется сразу после; в окне guard не должен напомнить.
  ctx.lease?.beginTransition({ draft: pending.draft, stage })
  const response = submitDraft({ root: ctx.root, cwd: ctx.root, id: ctx.task, draft: pending.draft, runners: ctx.runners!, now: ctx.now, reviewJobId: pending.jobId })
  ctx.afterSubmit?.()
  if (response.result === 'pending' && !response.backgroundReview) {
    const fresh = loadTask({ root: ctx.root, id: ctx.task })
    const target = 'state' in fresh ? waitTarget(fresh.state) : null
    if (target) ctx.lease?.retarget(target)
    return 'continue'
  }

  return response
}

function showStep(ctx: Context, state: TaskState): FlowResponse {
  let session = state.session
  if (!session) return noSession()
  if (!session.sessionId) {
    let migrated: Session | undefined
    const expected = session
    const result = withTaskLock(ctx.root, ctx.task, () => {
      const fresh = loadTask({ root: ctx.root, id: ctx.task })
      if (!('state' in fresh)) return fresh.response
      migrated = fresh.state.session
      if (!migrated || migrated.resultFile !== expected.resultFile || migrated.stage !== expected.stage) return blocked('Сессия Plannotator сменилась. Повторите flow wait.')
      if (!migrated.sessionId) { migrated.sessionId = randomUUID(); writeState(ctx.root, fresh.state) }
      return { result: 'ok' as const, task: ctx.task, stages: fresh.state.stages, current: currentStage(fresh.state), completed: currentStage(fresh.state) === null }
    })
    if (!migrated || result.result !== 'ok') return result
    session = migrated
  }
  if (session.status === 'stale') return staleDraft()
  if (repoRelative(ctx.root, ctx.root, session.resultFile) === null) return noSession()

  let polls = 0
  while (session.status !== 'closed' && !existsSync(session.resultFile)) {
    if (parentLost(ctx)) return blocked(INTERRUPTED)
    if (ctx.time() >= ctx.deadline) return { result: 'pending', task: ctx.task, stage: session.stage, draft: session.draft, instruction: 'Это таймаут, а не решение: сразу выполните flow wait снова. Комментарии пользователя сами не придут.' }

    ctx.sleep(Math.min(POLL_MS, Math.max(1, ctx.deadline - ctx.time())))
    polls += 1
    if (polls % STATE_CHECK_EVERY === 0 && !sameShow(ctx, session)) return blocked(INTERRUPTED)
  }

  return withTaskLock(ctx.root, ctx.task, () => consumeDecision(ctx.root, ctx.task, session!))
}

// Показ тот же, пока в состоянии не закрытая сессия с тем же файлом результата; сбой чтения состояния ожидание не прерывает.
function sameShow(ctx: Context, session: Session): boolean {
  try {
    const current = readState(ctx.root, ctx.task)?.session
    return current?.resultFile === session.resultFile && current.status !== 'closed'
  } catch {
    return true
  }
}

function noSession(): FlowResponse {
  return blocked('Показ не запускался. Сначала выполните: flow submit.')
}

function consumeDecision(root: string, id: string, expected: Session): FlowResponse {
  const loaded = loadTask({ root, id })
  if (!('state' in loaded)) return loaded.response

  const { state } = loaded
  const session = state.session
  if (!session) return noSession()
  if (session.resultFile !== expected.resultFile || session.sessionId !== expected.sessionId || session.stage !== expected.stage || session.draftHash !== expected.draftHash || session.target !== expected.target || session.reviewView?.path !== expected.reviewView?.path || session.reviewView?.hash !== expected.reviewView?.hash || (session.status !== 'closed' && currentStage(state) !== session.stage)) return blocked('Сессия Plannotator сменилась. Повторите flow wait.')
  if (JSON.stringify(session.basis) !== JSON.stringify(expected.basis)) return blocked('Основание сессии изменилось. Повторите flow wait.')
  if ((!session.basis && state.drift?.length) || session.basis?.some(item => fileHash(root, item.path) !== item.hash)) {
    if (state.session?.status === 'open') { state.session.status = 'stale'; writeState(root, state) }
    return blocked('Согласованный документ изменён; решение показа нельзя применить к прежнему основанию. Повторите flow submit.')
  }
  const unsynced = syncBlock(state)
  if (unsynced) return unsynced
  if (session.status === 'stale') return staleDraft()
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
  if (decision.kind === 'dismissed') return { result: 'dismissed', task: state.id, stage: session.stage, instruction: 'Согласование отклонено: стадия остаётся открытой. Сообщите пользователю, что согласования нет, и дальше не продолжайте.' }
  if (decision.kind === 'annotated') {
    markAnnotated(root, state, session)
    return { result: 'annotated', task: state.id, stage: session.stage, feedback: decision.feedback, ...(decision.annotationCount === undefined ? {} : { annotationCount: decision.annotationCount }), ...annotatedInstruction(session.stage) }
  }

  return finalize(root, state, session, decision.feedback)
}

// Замечания по более детальному документу: сначала доводим до approved именно его, верхние документы актуализируем после.
// С этого момента человек работает с документом: до approved повторное ревью агентом не перезапускается, submit открывает показ сразу.
function annotatedInstruction(stage: Session['stage']): { instruction?: string } {
  if (stage !== 'test-plan' && stage !== 'plan') return { instruction: 'Исправьте замечания в том же файле, снова выполните flow submit и сразу после него flow wait: без него решение не придёт. До approved на повторное ревью агентом не отправляйте — submit откроет показ без него.' }

  return { instruction: `Исправьте замечания только в черновике стадии ${stage}, снова выполните flow submit: до approved ревью агентом не перезапускается, submit сразу откроет показ; затем flow wait. Не открывайте для правок спеку и тест-план: сначала нужен approved этого документа. После него flow потребует привести более ранние документы к принятым изменениям (flow sync), пользователь эти правки не проверяет.` }
}

function markAnnotated(root: string, state: TaskState, session: Session): void {
  if (!isDocumentStage(session.stage) || state.annotated?.includes(session.stage)) return

  state.annotated = [...(state.annotated ?? []), session.stage]
  writeState(root, state)
}

function finalize(root: string, state: TaskState, session: Session, feedback?: string): FlowResponse {
  const { stage, draft, draftHash, target, reviewView, docReviewSkipped } = session
  if (stage === 'review') return finalizeReview(root, state, session, feedback)

  return finalizeDocument(root, state, { stage, draft, draftHash, target, reviewView, docReviewSkipped }, session, feedback)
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
