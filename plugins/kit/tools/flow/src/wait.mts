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
import type { Runners } from './runners.mts'
import { ReviewUnavailable } from './runners.mts'
import { submitDraft } from './submit.mts'
import { writeState } from './store.mts'
import { loadTask, loadTaskLocked, withTaskLock } from './task-access.mts'
import type { FlowResponse, Session, TaskState } from './types.mts'

export const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function waitForDecision({ root, id, timeoutMs, sleep = sleepSync, runners, now = new Date() }: { root: string; id?: string; timeoutMs: number; sleep?: (ms: number) => void; runners?: Runners; now?: Date }): FlowResponse {
  const loaded = loadTaskLocked({ root, id })
  if (!('state' in loaded)) return loaded.response

  const task = loaded.state.id
  const stage = currentStage(loaded.state)
  const pending = stage && isDocumentStage(stage) ? loaded.state.reviews?.[stage] : undefined
  if (runners?.review.wait && pending?.status === 'waiting' && (stage === 'plan' || stage === 'test-plan' || stage === 'spec')) {
    try {
      const result = runners.review.wait({ cwd: root, draft: pending.draft, id: pending.jobId, timeoutMs })
      if (!result || 'pending' in result) {
        const instruction = result ? `Автоматическое ревью выполняется. ${result.instruction} После решения пользователя повторите flow wait.` : 'Автоматическое ревью выполняется. Повторите flow wait.'
        return { result: 'pending', backgroundReview: true, task, stage, draft: pending.draft, instruction }
      }
    } catch (error) {
      if (!(error instanceof ReviewUnavailable)) throw error
      // Повторное чтение под блокировкой возвращает причину и освобождает состояние для явного повтора.
    }
    const current = loadTaskLocked({ root, id: task })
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
  let session = loaded.state.session
  if (!session) return noSession()
  if (!session.sessionId) {
    let migrated: Session | undefined
    const result = withTaskLock(root, task, () => {
      const fresh = loadTask({ root, id: task })
      if (!('state' in fresh)) return fresh.response
      migrated = fresh.state.session
      if (!migrated || migrated.resultFile !== session!.resultFile || migrated.stage !== session!.stage) return blocked('Сессия Plannotator сменилась. Повторите flow wait.')
      if (!migrated.sessionId) { migrated.sessionId = randomUUID(); writeState(root, fresh.state) }
      return { result: 'ok', task, stages: fresh.state.stages, current: currentStage(fresh.state), completed: currentStage(fresh.state) === null }
    })
    if (!migrated || result.result !== 'ok') return result
    session = migrated
  }
  if (session.status === 'stale') return staleDraft()
  if (repoRelative(root, root, session.resultFile) === null) return noSession()

  const deadline = Date.now() + timeoutMs
  while (session.status !== 'closed' && !existsSync(session.resultFile)) {
    if (Date.now() >= deadline) return { result: 'pending', task, stage: session.stage, draft: session.draft, instruction: 'Это таймаут, а не решение: сразу выполните flow wait снова. Комментарии пользователя сами не придут.' }

    sleep(Math.min(500, Math.max(1, deadline - Date.now())))
  }

  return withTaskLock(root, task, () => consumeDecision(root, task, session))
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
