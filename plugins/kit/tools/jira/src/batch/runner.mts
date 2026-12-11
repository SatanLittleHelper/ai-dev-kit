import { CliError, EXIT } from '../errors.mts'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fingerprintBatch, readBatch, stateFromManifest, withBatchLock, withStepReservation, writeBatch } from './store.mts'
import { errorMessage, ReservationConflict } from './types.mts'
import type { BatchDependencies, BatchItem, BatchManifest, BatchReport, BatchReportEntry, BatchState, CreatedResult } from './types.mts'

interface Request { manifest: BatchManifest; confirm: string; mode?: 'create' | 'resume' | 'replace' }
export type ReconcileDecision = { kind: 'key'; key: string; url: string } | { kind: 'absent' }

export function buildReport(state: BatchState): BatchReportEntry[] {
  const report: BatchReportEntry[] = []
  const queued = []
  for (const item of state.items) {
    if (item.key) {
      report.push({ step: item.step, key: item.key, url: item.url!, ...(!item.roadmapWritten && {
        parent: item.parent, parentCheck: item.parentCheck, reason: item.reason ?? 'Требуется сверка',
      }) })
    } else if (item.status === 'queued') {
      queued.push(item.step)
      if (item.reason) report.push({ step: item.step, reason: item.reason })
    }
    else report.push({ step: item.step, ...(item.status === 'unknown' && { status: 'unknown' }), reason: item.reason ?? item.status })
  }
  if (queued.length) report.push({ queued })
  return report
}

function stop(state: BatchState, step: string, result: BatchReport['result'] = 'stopped'): BatchReport {
  return { result, stoppedAt: step, report: buildReport(state) }
}

function status(item: BatchItem, value: BatchItem['status'], reason?: string): void {
  item.status = value
  item.reason = reason
  const attempt = item.attempts.at(-1)
  if (attempt) { attempt.status = value; attempt.reason = reason }
}

function recoverInterrupted(path: string, state: BatchState): void {
  const interrupted = state.items.filter(i => i.status === 'submitting')
  if (!interrupted.length) return
  for (const item of interrupted) status(item, 'unknown', 'unknown: прервана отправка')
  writeBatch(path, state)
}

export async function readBatchStatus(path: string): Promise<BatchState> {
  try {
    return await withBatchLock(path, async () => {
      const state = readBatch(path)
      recoverInterrupted(path, state)
      return state
    })
  } catch (error) {
    // Активный владелец ещё может получить ключ. При нём статус только читает атомарный снимок.
    if (!(error instanceof CliError) || error.code !== EXIT.LOCKED) throw error
    return readBatch(path)
  }
}

function saveKey(path: string, state: BatchState, item: BatchItem, created: CreatedResult): void {
  assertUniqueKey(state, item, created.key)
  status(item, 'created')
  item.key = created.key
  item.url = created.url
  item.parentCheck = 'pending'
  const attempt = item.attempts.at(-1)
  if (attempt && !attempt.key) attempt.key = created.key
  writeBatch(path, state)
}

function assertUniqueKey(state: BatchState, item: BatchItem, key: string): void {
  const other = state.items.find(candidate => candidate.step !== item.step && candidate.key === key)
  if (other) throw new Error(`Ключ ${key} уже назначен шагу ${other.step}.`)
}

async function finishItem(path: string, state: BatchState, item: BatchItem, deps: BatchDependencies): Promise<boolean> {
  if (item.roadmapWritten) return true
  try {
    if (item.parentCheck !== 'match') {
      item.parentCheck = await deps.verifyParent(item.key!, item.parent)
      if (item.parentCheck !== 'match') throw new Error(`Связь с ${item.parent}: ${item.parentCheck}`)
    }
    await deps.writeTicket(state.projectRoot, state.roadmap, item.step, item.key!)
    item.roadmapWritten = true
    delete item.reason
  } catch (error) {
    if (item.parentCheck === 'pending') item.parentCheck = 'unknown'
    item.reason = errorMessage(error)
  }
  writeBatch(path, state)
  return item.roadmapWritten
}

// При аварии reservation в памяти исчезает, но сохранённая попытка всё ещё занимает шаг.
function checkOtherBatches(path: string, roadmap: string, step: string): void {
  for (const name of readdirSync(dirname(path))) {
    const file = join(dirname(path), name)
    if (!name.endsWith('.json') || file === path) continue
    const other = readBatch(file)
    if (other.roadmap === roadmap && other.items.some(i => i.step === step && ['unknown', 'submitting', 'created'].includes(i.status))) {
      throw new ReservationConflict(step)
    }
  }
}

async function submit(path: string, state: BatchState, item: BatchItem, deps: BatchDependencies): Promise<boolean> {
  checkOtherBatches(path, state.roadmap, item.step)
  try { deps.checkTicket?.(state.projectRoot, state.roadmap, item.step) }
  catch (error) { item.reason = errorMessage(error); writeBatch(path, state); return false }
  const draft = state.manifest.items.find(d => d.step === item.step)!
  const snapshot = { title: draft.title, body: draft.body }
  item.snapshot = snapshot
  item.parent = state.parent
  item.attempts.push({ fingerprint: state.fingerprint, jira: state.jira, project: state.project, type: state.type,
    parent: state.parent, snapshot, startedAt: new Date().toISOString(), status: 'submitting' })
  status(item, 'submitting')
  writeBatch(path, state)
  try {
    const result = await deps.create(item, snapshot, async created => saveKey(path, state, item, created))
    if (result.kind === 'created' && !item.key) saveKey(path, state, item, result)
    else if (result.kind !== 'created' && !item.key) status(item, result.kind, result.reason)
  } catch (error) {
    if (!item.key) status(item, 'unknown', errorMessage(error))
    else { item.reason = errorMessage(error); item.parentCheck = 'unknown' }
    writeBatch(path, state)
    return false
  }
  writeBatch(path, state)
  return Boolean(item.key) && finishItem(path, state, item, deps)
}

async function advance(path: string, state: BatchState, req: Request, deps: BatchDependencies): Promise<BatchReport> {
  for (const item of state.items) {
    if (item.status === 'created' && !await finishItem(path, state, item, deps)) return stop(state, item.step)
    if (item.status === 'unknown') return stop(state, item.step)
  }
  const remaining = state.items.filter(i => i.status !== 'created')
  if (!remaining.length) return { result: 'completed', report: buildReport(state) }
  const { manifest, confirm, mode } = req
  if (mode === 'replace') {
    const steps = new Set(remaining.map(i => i.step))
    if (manifest.items.length !== steps.size || manifest.items.some(d => !steps.has(d.step))) throw new Error('Нужен manifest всех оставшихся шагов пакета.')
    if (manifest.attemptNumber !== state.manifest.attemptNumber + 1) return stop(state, remaining[0].step, 'needs-confirmation')
  } else {
    const absent = remaining.find(i => i.status === 'confirmed-absent')
    if (absent || confirm !== state.fingerprint) return stop(state, absent?.step ?? remaining[0].step, 'needs-confirmation')
  }
  if (fingerprintBatch(manifest) !== confirm) return stop(state, remaining[0].step, 'needs-confirmation')
  let preflight
  try { preflight = await deps.inspect(manifest) }
  catch (error) {
    const failed = remaining[0]!
    failed.reason = errorMessage(error)
    writeBatch(path, state)
    return stop(state, failed.step)
  }
  if (preflight.fingerprint !== confirm) return stop(state, remaining[0].step, 'needs-confirmation')
  // Подтверждённый текст и параметры всего остатка фиксируются одной записью до первого POST.
  Object.assign(state, { manifest, fingerprint: confirm, project: manifest.project, parent: manifest.parent, type: manifest.type })
  for (const item of remaining) {
    if (item.status === 'confirmed-absent') { item.status = 'queued'; delete item.reason }
  }
  writeBatch(path, state)
  for (const draft of manifest.items) {
    const item = state.items.find(i => i.step === draft.step)!
    if (item.status === 'queued' && !await submit(path, state, item, deps)) return stop(state, item.step)
  }
  return { result: 'completed', report: buildReport(state) }
}

function reserve<T>(state: BatchState, action: () => Promise<T>): Promise<T> {
  const steps = state.items.filter(i => !i.roadmapWritten).map(i => i.step).sort()
  const next = (n: number): Promise<T> => n === steps.length ? action() :
    withStepReservation(state.projectRoot, state.roadmap, steps[n], () => next(n + 1))
  return next(0)
}

export async function processBatch(path: string, req: Request, deps: BatchDependencies,
  reconciliation?: { step: string; decision: ReconcileDecision }): Promise<BatchReport> {
  return withBatchLock(path, async () => {
    const existing = existsSync(path)
    if (existing && req.mode === 'create') throw new Error('Пакет уже существует. Используйте batch status или resume.')
    const state = existing ? readBatch(path) : stateFromManifest(req.manifest, req.confirm)
    if (req.manifest.id !== state.id || req.manifest.roadmap !== state.roadmap || req.manifest.jira !== state.jira) {
      throw new Error('Изменились пакет, роадмап или экземпляр Jira.')
    }
    // Проверяем сохранённую версию заново под lock: другая команда могла завершиться после чтения CLI.
    if (req.mode === 'resume') req = { manifest: state.manifest, confirm: state.fingerprint, mode: 'resume' }
    recoverInterrupted(path, state)
    return reserve(state, async () => {
      if (reconciliation) {
        const { step, decision } = reconciliation
        const item = state.items.find(i => i.step === step)
        const duplicateTicketConflict = /^Ключ .+ уже назначен другому шагу роадмапа\.$/.test(item?.reason ?? '')
        const correctableManualKey = item?.manualKey && item.status === 'created' && !item.roadmapWritten && (item.parentCheck !== 'match' || duplicateTicketConflict)
        if (!item || (item.status !== 'unknown' && !correctableManualKey)) throw new Error('Ручная сверка доступна только для unknown или ошибочного ключа ручной сверки.')
        checkOtherBatches(path, state.roadmap, step)
        if (decision.kind === 'absent') {
          if (item.key && !item.manualKey) throw new Error('В состоянии уже есть ключ Jira; используйте batch status и проверьте его перед reconcile --absent.')
          if (item.manualKey && item.key && !item.rejectedKeys?.includes(item.key)) item.rejectedKeys = [...(item.rejectedKeys ?? []), item.key]
          if (item.manualKey) {
            delete item.key
            delete item.url
            delete item.manualKey
            item.parentCheck = 'pending'
          }
          status(item, 'confirmed-absent', 'Отсутствие карточки подтверждено')
          writeBatch(path,state)
          return { result: 'completed', report: buildReport(state) }
        }
        deps.checkTicket?.(state.projectRoot, state.roadmap, step, decision.key)
        if (item.manualKey && item.key && item.key !== decision.key) item.rejectedKeys = [...(item.rejectedKeys ?? []), item.key]
        item.manualKey = true
        saveKey(path,state,item,decision)
        // Сверка только записывает результат шага (родитель, роадмап); очередь продолжает batch resume.
        const finish = async () => await finishItem(path, state, item, deps) ? { result: 'completed' as const, report: buildReport(state) } : stop(state, step)
        return deps.withSession ? deps.withSession(finish) : finish()
      }
      const run = () => advance(path, state, req, deps)
      return deps.withSession ? deps.withSession(run) : run()
    })
  })
}

export function reconcileBatch(path: string, step: string, decision: ReconcileDecision, deps: BatchDependencies): Promise<BatchReport> {
  const state = readBatch(path)
  return processBatch(path, { mode: 'resume', manifest: state.manifest, confirm: state.fingerprint }, deps, { step, decision })
}
