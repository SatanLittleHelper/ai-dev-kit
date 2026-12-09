import type { StageName } from './stages.mts'
import type { TaskState } from './types.mts'

export type HistoryEvent = 'start' | 'done' | 'skip' | 'restart' | 'upgrade'
export interface HistoryEntry {
  at: string
  event: HistoryEvent
  stage?: StageName
  reason?: string
}

let clock: () => Date = () => new Date()

// Подмена часов нужна тестам; в рабочем коде время берётся в момент самой записи перехода.
export function setClock(next: () => Date): void {
  clock = next
}

export const now = (): Date => clock()

export function mark(state: TaskState, event: HistoryEvent, stage?: StageName, at: Date = now(), reason?: string): void {
  state.history = [...(state.history ?? []), { at: at.toISOString(), event, ...(stage ? { stage } : {}), ...(reason ? { reason } : {}) }]
}
