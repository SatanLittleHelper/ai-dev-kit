import { mkdirSync, rmdirSync } from 'node:fs'
import { invalidate } from './invalidate.mts'
import { unavailableDocuments } from './availability.mts'
import { blocked, currentStage } from './responses.mts'
import { CorruptedState, listStates, readState, statePath, writeState } from './store.mts'
import type { BlockedResponse, FlowResponse, NeedsInputResponse, ResetNotice, TaskState } from './types.mts'

export type Loaded = { state: TaskState; reset?: ResetNotice } | { response: BlockedResponse | NeedsInputResponse }

export function selectTask({ root, id }: { root: string; id?: string }): Loaded {
  try { return select({ root, id }) } catch (error) {
    if (error instanceof CorruptedState) return { response: blocked(id === undefined ? `${error.message}. Укажите --task <id>, чтобы работать с исправной задачей.` : error.message) }
    throw error
  }
}

function select({ root, id }: { root: string; id?: string }): Loaded {
  if (id !== undefined) {
    const state = readState(root, id)
    return state ? { state } : { response: blocked(`Задача ${id} не найдена.`) }
  }

  const states = listStates(root)
  if (states.length === 0) return { response: blocked('Задача не начата. Выполните: flow start <id>.') }

  const open = states.filter(state => currentStage(state) !== null || unavailableDocuments(root, state).length > 0)
  if (open.length === 0) return { response: blocked('Все задачи завершены. Укажите --task <id> или начните новую: flow start <id>.') }
  if (open.length > 1) return { response: { result: 'needs-input', question: 'Какая задача имеется в виду?', options: open.map(state => state.id) } }

  return { state: open[0] }
}

export function loadTask({ root, id }: { root: string; id?: string }): Loaded {
  try {
    const selected = select({ root, id })
    if (!('state' in selected)) return selected

    const unavailable = unavailableDocuments(root, selected.state)
    if (unavailable.length) {
      const details = unavailable.map(item => `${item.stage}: ${item.path} (${item.kind === 'missing' ? 'файл отсутствует' : 'ошибка доступа'})`).join('; ')
      return { response: { result: 'blocked', kind: 'unavailable', reason: `Документы задачи ${selected.state.id} недоступны: ${details}. Восстановите файл или подтвердите сброс через flow reset-missing.` } }
    }

    const before = JSON.stringify(selected.state.drift)
    let reset: ResetNotice | undefined
    try { reset = invalidate(root, selected.state) } catch (error) {
      return { response: { result: 'blocked', kind: 'unavailable', reason: `Не удалось проверить документы задачи ${selected.state.id}: ${error instanceof Error ? error.message : String(error)}` } }
    }
    if (reset || JSON.stringify(selected.state.drift) !== before) writeState(root, selected.state)

    return { state: selected.state, reset }
  } catch (error) {
    if (error instanceof CorruptedState) return { response: blocked(id === undefined ? `${error.message}. Укажите --task <id>, чтобы работать с исправной задачей.` : error.message) }
    throw error
  }
}

export function withTaskLock(root: string, id: string, operation: () => FlowResponse): FlowResponse {
  const lock = `${statePath(root, id)}.lock`
  try {
    mkdirSync(lock)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return blocked(`Задача ${id} уже обрабатывается. Повторите команду после завершения операции. Если процесс был прерван, проверьте блокировку ${lock}.`)
    throw error
  }
  try {
    return operation()
  } finally {
    rmdirSync(lock)
  }
}

// Для начального чтения вне перехода: выбор без побочных эффектов, затем проверка и возможная запись drift под lock.
export function loadTaskLocked({ root, id }: { root: string; id?: string }): Loaded {
  const selected = selectTask({ root, id })
  if (!('state' in selected)) return selected
  let loaded: Loaded | undefined
  const result = withTaskLock(root, selected.state.id, () => {
    loaded = loadTask({ root, id: selected.state.id })
    return 'response' in loaded ? loaded.response : { result: 'ok', task: loaded.state.id, stages: loaded.state.stages, current: currentStage(loaded.state), completed: currentStage(loaded.state) === null }
  })
  return loaded ?? { response: result as BlockedResponse }
}
