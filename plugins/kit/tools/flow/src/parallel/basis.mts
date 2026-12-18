import type { DocumentStageName } from '../stages.mts'
import type { TaskState } from '../types.mts'
import { invalidateOn, parallelOf } from './branches.mts'

// Документная стадия изменилась после согласования: спека останавливает обе ветки, планы — свою.
export function onDocumentChange(state: TaskState, stage: DocumentStageName): void {
  if (state.route !== 'parallel') return
  if (stage === 'spec') invalidateOn(state, 'spec')
  else if (stage === 'plan') invalidateOn(state, 'plan')
  else if (stage === 'test-plan') invalidateOn(state, 'testPlan')
}

// После смены основания на показ идут только планы, затронутые изменением и уже согласованные.
export function affectedPlans(state: TaskState, touched: ('plan' | 'test-plan')[]): ('plan' | 'test-plan')[] {
  return touched.filter(name => state.stages.find(stage => stage.name === name)?.status === 'done')
}

// Незатронутый согласованный план остаётся согласованным после записанной проверки соответствия; без записи отказ.
export function restoreUnaffected(state: TaskState, shown: ('plan' | 'test-plan')[], note: string): { ok: boolean; reason?: string } {
  if (!note.trim()) return { ok: false, reason: 'Нужна записанная проверка соответствия незатронутого плана.' }
  const parallel = parallelOf(state)
  for (const name of ['plan', 'test-plan'] as const) {
    if (shown.includes(name) || state.stages.find(stage => stage.name === name)?.status !== 'done') continue
    parallel.restored = [...(parallel.restored ?? []), { stage: name, note: note.trim() }]
  }
  return { ok: true }
}
