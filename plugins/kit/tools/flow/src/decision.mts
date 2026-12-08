import type { Stage, TaskState } from './types.mts'

export const DECISIONS = ['fix', 'test-only', 'no-code', 'need-info'] as const

export type BugDecision = (typeof DECISIONS)[number]

export const needsCode = (decision: BugDecision): boolean => decision === 'fix' || decision === 'test-only'

// Текст раздела «## <title>» до следующего раздела второго уровня.
export function section(markdown: string, title: string): string | undefined {
  const parts = markdown.split(/^## +/m).slice(1)
  const found = parts.find(part => part.split('\n', 1)[0].trim() === title)
  if (found === undefined) return undefined
  return found.includes('\n') ? found.slice(found.indexOf('\n') + 1).trim() : ''
}

export function decisionOf(markdown: string): BugDecision | undefined {
  const value = section(markdown, 'Решение')?.replace(/^`(.*)`$/, '$1')
  return DECISIONS.find(decision => decision === value)
}

// Решение диагноза определяет, какие стадии не нужны; применяется заново после каждого сброса стадий.
export function applyDecision(state: TaskState): void {
  const decision = state.decision
  if (!decision) return

  const unused: Stage[] = needsCode(decision)
    ? state.stages.filter(stage => stage.name === 'handoff')
    : state.stages.slice(state.stages.findIndex(stage => stage.name === 'diagnosis') + 1).filter(stage => stage.name !== 'handoff')
  for (const stage of unused) {
    if (stage.status !== 'pending') continue

    stage.status = 'skipped'
    stage.reason = `решение диагноза: ${decision}`
  }
}

// После сброса стадий: сброшенный диагноз отменяет решение и передачу, иначе пропуски восстанавливаются.
export function afterReset(state: TaskState): void {
  if (state.stages.find(stage => stage.name === 'diagnosis')?.status === 'pending') {
    delete state.decision
    delete state.handoff
    return
  }
  applyDecision(state)
}
