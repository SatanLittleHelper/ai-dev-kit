// Порог простоя, файл активности и сообщение о простое: общие для раннера, `status` и `wait`.
import { join } from 'node:path'
import { pidIsAlive, readJsonOrNull } from './common.mts'
import { stallMinuteMs } from './tuning.mts'

export const DEFAULT_STALL_MIN = 10
export const ACTIVITY_FILE = 'activity.json'

// Порог фиксируется в состоянии при старте прогона (как `timeout_min`); состояние без поля даёт значение по умолчанию.
export const stallThresholdMin = (state: { stall_min?: number | null } | null | undefined): number => state?.stall_min ?? DEFAULT_STALL_MIN

// Файл активности и порог прогона для раннера: один источник для циклов ревью и реализации.
export const activityOf = (dir: string, state: { stall_min?: number | null } | null | undefined): { file: string; stallMin: number } =>
  ({ file: join(dir, ACTIVITY_FILE), stallMin: stallThresholdMin(state) })

export interface StallReport {
  stall: { silentMin: number; thresholdMin: number; pid: number; agentPid: number | null; lastOutputAt: number }
  instruction: string
}

export const stallInstruction = (silentMin: number): string =>
  `Сообщите пользователю, что процесс sidecar молчит ${silentMin} мин: возможно, хост модели недоступен. `
  + 'Предложите варианты: ждать (круг остановит общий дедлайн) или прервать по решению пользователя. '
  + 'Для начатого прогона смена профиля идёт через reset и новый старт с --profile codex. '
  + 'Остановку процесса выполняйте только после согласия пользователя и только для процессов, которые вы запустили.'

// Тишина считается по записанному времени последних байтов, а не по состоянию процесса. Файл чужого или упавшего
// процесса sidecar (PID не жив) игнорируется. Ничего не останавливает и не меняет.
export function readStall(dir: string, now: number = Date.now()): StallReport | null {
  const { lastOutputAt, stallMin, pid, agentPid } = readJsonOrNull(join(dir, ACTIVITY_FILE)) ?? {}
  if (!Number.isFinite(lastOutputAt) || !Number.isInteger(stallMin) || !Number.isInteger(pid) || !pidIsAlive(pid)) return null
  const minuteMs = stallMinuteMs()
  const silentMs = now - lastOutputAt
  if (silentMs < stallMin * minuteMs) return null
  const silentMin = Math.floor(silentMs / minuteMs)
  return { stall: { silentMin, thresholdMin: stallMin, pid, agentPid: agentPid ?? null, lastOutputAt }, instruction: stallInstruction(silentMin) }
}
