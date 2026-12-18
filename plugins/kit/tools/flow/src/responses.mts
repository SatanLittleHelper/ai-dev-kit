import { activeStages } from './parallel/route.mts'
import { isDocumentStage } from './stages.mts'
import type { StageName } from './stages.mts'
import type { BlockedResponse, OkResponse, ResetNotice, TaskState } from './types.mts'

export const blocked = (reason: string): BlockedResponse => ({ result: 'blocked', reason })

// Текущая стадия — первая, не закрытая и не пропущенная.
// На маршруте parallel активных стадий несколько: командами работает открытый показ, затем документная стадия, затем первая активная.
export function currentStage(state: TaskState): StageName | null {
  if (state.route !== 'parallel') return state.stages.find(stage => stage.status === 'pending')?.name ?? null
  const active = activeStages(state)
  const shown = state.session?.stage
  if (shown && (active as string[]).includes(shown)) return shown as StageName
  return active.find(isDocumentStage) ?? active[0] ?? null
}

export function ok(state: TaskState, reset?: ResetNotice): OkResponse {
  const current = currentStage(state)
  return { result: 'ok', task: state.id, stages: state.stages, current, ...(state.route === 'parallel' ? { active: activeStages(state) } : {}), completed: current === null, ...(state.type === 'bug' || state.type === 'quick' ? { type: state.type } : {}), ...(reset ? { reset } : {}), ...(state.drift?.length ? { drift: state.drift.map(entry => ({ stage: entry.stage, file: entry.path })) } : {}), ...(state.disagreements?.length ? { disagreements: state.disagreements } : {}) }
}
