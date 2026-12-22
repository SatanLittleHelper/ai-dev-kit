import { fileHash } from './evidence.mts'
import { isToleratedMissing } from './invalidate.mts'
import { CorruptedState, listByStepDir, readState } from './store.mts'
import type { FlowResponse, TaskState, TimeTask } from './types.mts'

const HOUR = 3_600_000
const DEFAULT_GAP = 3
const KEYS = { spec: 'spec', 'test-plan': 'testPlan', plan: 'plan' } as const

export interface TimeQuery { root: string; id?: string; stepDir?: string; gapHours?: number }
type Documents = TimeTask['documents']

// Готовность к закрытию шага не зависит от наличия истории: review закрыт (пропуск не считается), документы-доказательства не изменены.
function closeReadiness(root: string, state: TaskState): TimeTask {
  const documents: Documents = {}
  let reason: string | undefined
  if (state.stages.find(stage => stage.name === 'review')?.status !== 'done') reason = 'стадия review не закрыта (пропуск не считается)'
  if (state.drift?.length) reason ??= 'документы изменены после согласования'
  const spec = state.stages.find(stage => stage.name === (state.type === 'bug' ? 'diagnosis' : 'spec'))
  if (state.type !== 'quick' && (spec?.evidence === undefined || spec.hash === undefined || spec.status === 'pending')) reason ??= 'спека не зарегистрирована как согласованный документ'
  for (const stage of state.stages) {
    if (stage.evidence === undefined || stage.hash === undefined) continue
    const key = KEYS[stage.name as keyof typeof KEYS]
    if (key) documents[key] = { path: stage.evidence, hash: stage.hash }
    const current = fileHash(root, stage.evidence)
    if (current === stage.hash || (current === null && isToleratedMissing(root, state, stage.name))) continue
    reason ??= current === null ? `документ ${stage.name} удалён` : `документ ${stage.name} изменён после согласования`
  }
  return { id: state.id, found: true as const, closeReady: reason === undefined, ...(reason ? { reason } : {}), documents }
}

function validHistory(history: unknown): history is { at: string; event: string }[] {
  if (!Array.isArray(history)) return false
  let previous = -Infinity
  return history.every(entry => {
    const time = typeof entry?.at === 'string' ? Date.parse(entry.at) : Number.NaN
    const sound = Number.isFinite(time) && time >= previous && typeof entry.event === 'string'
    previous = time
    return sound
  })
}

export function timeOf({ root, id, stepDir, gapHours = DEFAULT_GAP }: TimeQuery): FlowResponse {
  if ((id === undefined) === (stepDir === undefined)) return { result: 'blocked', reason: 'Укажите ровно один селектор: --task <id> или --step-dir <папка>.' }
  if (!Number.isFinite(gapHours) || gapHours <= 0) return { result: 'blocked', reason: '--gap — положительное число часов.' }

  const dir = stepDir?.replace(/\/+$/, '')
  const state = (() => {
    try {
      if (id !== undefined) return readState(root, id)
      const matches = listByStepDir(root, dir!)
      if (matches.length > 1) {
        return { result: 'blocked', kind: 'ambiguous', reason: `Папке ${dir} соответствует несколько задач: ${matches.map(item => item.id).join(', ')}.`, task: { found: false } } as const
      }
      return matches[0]
    } catch (error) {
      if (error instanceof CorruptedState) return { result: 'blocked', kind: 'error', reason: error.message, task: { found: false } } as const
      throw error
    }
  })()
  if (state && 'result' in state) return state
  if (!state) return { result: 'blocked', kind: 'not-found', reason: 'Задача flow не найдена.', task: { found: false } }

  const task = closeReadiness(root, state)
  if (state.history !== undefined && !validHistory(state.history)) return { result: 'blocked', kind: 'error', reason: 'История задачи повреждена: неверные даты или порядок.', task }
  const history = state.history ?? []
  if (history[0]?.event !== 'start') return { result: 'blocked', kind: 'no-data', reason: 'Нет данных о времени: история неполная или отсутствует.', task }

  let counted = 0
  let skipped = 0
  let total = 0
  for (let index = 1; index < history.length; index += 1) {
    const length = Date.parse(history[index].at) - Date.parse(history[index - 1].at)
    if (length <= gapHours * HOUR) {
      total += length
      counted += 1
    } else {
      skipped += 1
    }
  }
  if (counted === 0 || total === 0) return { result: 'blocked', kind: 'no-data', reason: 'Нет данных о времени: не учтён ни один интервал.', task }

  const days = Math.max(0.1, Math.round((total / HOUR / 6) * 10) / 10)
  return { result: 'ok', task, hours: Math.round((total / HOUR) * 100) / 100, days, gapHours, approximate: true, intervals: { counted, skipped } }
}
