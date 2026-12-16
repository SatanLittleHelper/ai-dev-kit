import { mark } from './history.mts'
import { blocked, ok } from './responses.mts'
import { STAGE_NAMES } from './stages.mts'
import { writeState } from './store.mts'
import { loadTask, selectTask, withTaskLock } from './task-access.mts'
import type { FlowResponse } from './types.mts'

// Лёгкий маршрут оказался тесным: добавляет документные стадии перед implement и возвращает задачу на обычный маршрут.
export function upgradeTask({ root, id, reason }: { root: string; id?: string; reason?: string }): FlowResponse {
  const loaded = selectTask({ root, id })
  if (!('state' in loaded)) return loaded.response

  const task = loaded.state.id
  return withTaskLock(root, task, () => upgrade(root, task, reason))
}

function upgrade(root: string, id: string, reason: string | undefined): FlowResponse {
  const loaded = loadTask({ root, id })
  if (!('state' in loaded)) return loaded.response

  const { state, reset } = loaded
  if (state.type !== 'quick') return blocked(`Задача ${id} не на маршруте quick: upgrade не нужен.`)

  const why = reason?.trim()
  if (!why) return blocked('Для upgrade нужна причина: --reason "<почему задача не простая>".')

  const implement = state.stages.find(stage => stage.name === 'implement')
  if (implement?.status !== 'pending') {
    return blocked('Стадия implement уже закрыта: откатить её нельзя. Доведите задачу до конца, расширение ведите отдельной задачей.')
  }

  state.type = 'task'
  state.stages = STAGE_NAMES.map(name => state.stages.find(stage => stage.name === name) ?? { name, status: 'pending' as const })
  delete state.method
  mark(state, 'upgrade', undefined, undefined, why)
  writeState(root, state)

  return ok(state, reset)
}
