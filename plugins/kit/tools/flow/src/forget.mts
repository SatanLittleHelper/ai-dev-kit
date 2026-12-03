import { rmSync } from 'node:fs'
import { CorruptedState, listByStepDir, statePath } from './store.mts'
import type { FlowResponse } from './types.mts'

export function forgetTasks({ root, stepDir, check = false }: { root: string; stepDir: string; check?: boolean }): FlowResponse {
  try {
    const tasks = listByStepDir(root, stepDir)
    const live = tasks.filter(state => state.stages.find(stage => stage.name === 'pr')?.status !== 'done')
    if (live.length) return { result: 'blocked', reason: `Есть незавершённые задачи: ${live.map(state => state.id).join(', ')}. Завершите их или удалите состояние вручную.` }

    if (!check) {
      for (const state of tasks) rmSync(statePath(root, state.id), { force: true })
    }
    return { result: 'ok', forgotten: tasks.map(state => state.id) }
  } catch (error) {
    if (error instanceof CorruptedState) return { result: 'blocked', reason: error.message }
    throw error
  }
}
