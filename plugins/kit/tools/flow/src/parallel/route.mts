import type { StageName } from '../stages.mts'
import type { TaskState } from '../types.mts'
import { emptyParallel } from './types.mts'

export const PARALLEL_STAGE_NAMES = ['ticket', 'in-progress', 'spec', 'plan', 'implement', 'test-plan', 'tests', 'merge', 'simplify', 'check', 'local-test', 'review', 'pr'] as const

const DEPENDENCIES: Partial<Record<StageName, StageName[]>> = { implement: ['plan'], 'test-plan': ['plan'], tests: ['test-plan'], merge: ['implement', 'tests'] }

export const prerequisites = (name: StageName): StageName[] => {
  const index = (PARALLEL_STAGE_NAMES as readonly string[]).indexOf(name)
  return DEPENDENCIES[name] ?? (index > 0 ? [PARALLEL_STAGE_NAMES[index - 1]] : [])
}

// Ожидающие стадии, чьи предпосылки закрыты или пропущены; у линейных маршрутов это одна первая ожидающая.
export function activeStages(state: TaskState): StageName[] {
  const pending = state.stages.filter(stage => stage.status === 'pending')
  if (state.route !== 'parallel') return pending.slice(0, 1).map(stage => stage.name)

  const finished = (name: StageName): boolean => state.stages.find(stage => stage.name === name)?.status !== 'pending'
  return pending.filter(stage => prerequisites(stage.name).every(finished)).map(stage => stage.name)
}

const TAIL: StageName[] = ['merge', 'simplify', 'check', 'local-test', 'review', 'pr']

// Стадии, зависящие от содержания документа: при перезапуске сбрасываются только они, независимая ветка сохраняется.
export const contentDependents = (name: StageName): StageName[] =>
  name === 'spec' ? ['plan', 'implement', 'test-plan', 'tests', ...TAIL] : name === 'plan' ? ['implement', ...TAIL] : name === 'test-plan' ? ['tests', ...TAIL] : []

// Переводит задачу на parallel, сохраняя закрытые стадии.
export function adoptParallelRoute(state: TaskState): void {
  state.route = 'parallel'
  state.stages = PARALLEL_STAGE_NAMES.map(name => state.stages.find(stage => stage.name === name) ?? { name, status: 'pending' as const })
  state.parallel ??= emptyParallel()
}
