import { currentStage } from './responses.mts'
import { readableStates, readState } from './store.mts'
import type { TaskState } from './types.mts'

const segment = (state: TaskState): string => {
  const closed = state.stages.filter(stage => stage.status !== 'pending').length
  return `${state.id} ${currentStage(state) ?? '✓'} ${closed}/${state.stages.length}`
}

// Допустимы только `statusline` и `statusline --task <id>`; null — вызов с лишними аргументами.
export function statuslineArgs(argv: string[]): { id?: string } | null {
  const rest = [...argv]
  rest.splice(rest.indexOf('statusline'), 1)
  if (rest.length === 0) return {}

  return rest.length === 2 && rest[0] === '--task' && !rest[1]!.startsWith('--') ? { id: rest[1] } : null
}

// Только чтение: loadTask сбрасывает стадии и пишет файл, поэтому здесь он не используется.
// Любая ошибка (повреждённое состояние, нет каталога) — пустая строка: сегмент не ломает statusline.
export function statusLine({ root, id }: { root: string; id?: string }): string {
  try {
    if (id !== undefined) {
      const state = readState(root, id)
      return state ? segment(state) : ''
    }

    return readableStates(root).filter(state => currentStage(state) !== null).map(segment).join(' · ')
  } catch {
    return ''
  }
}
