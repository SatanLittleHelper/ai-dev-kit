import type { TaskState } from '../types.mts'
import { parallelOf } from './branches.mts'
import type { RunKind } from './types.mts'

export type FailureCause = 'implementation' | 'test' | 'infrastructure' | 'ambiguity'
export type Recipient = 'implement' | 'tests' | 'spec' | 'none'

const RECIPIENT: Record<FailureCause, Recipient> = { implementation: 'implement', test: 'tests', infrastructure: 'none', ambiguity: 'spec' }

export const classifyFailure = (cause: string): Recipient => RECIPIENT[cause as FailureCause] ?? 'none'

// Исправление сдано: затронутая проверка должна быть выполнена повторно, а прежний общий прогон недействителен.
export function markFixed(state: TaskState, kind: RunKind): void {
  const parallel = parallelOf(state)
  parallel.rerun = [...new Set([...(parallel.rerun ?? []), kind])]
  if (parallel.run) parallel.run.valid = false
}
