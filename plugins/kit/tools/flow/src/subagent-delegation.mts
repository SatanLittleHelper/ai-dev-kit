import { resolve } from 'node:path'
import { loadDevConventions, section } from '../../sidecar/src/config.mts'
import { AGENT_CAPABILITIES, capabilityOf } from './agent-capabilities.mts'
import type { CapabilityTable, SupportedCapability } from './agent-capabilities.mts'
import type { ImplementMethod, StageName } from './stages.mts'
import type { TaskState, TestPlanMode } from './types.mts'

export interface DelegationSource {
  label: string
  path: string
}

export type DelegableStage = 'test-plan' | 'plan' | 'implement'

export interface DecideInput {
  root: string
  state: TaskState
  stage: StageName
  method?: ImplementMethod
  agent?: string
  testPlan: TestPlanMode
  planPath?: string
  capabilities?: CapabilityTable
  noSubagents?: boolean
}

export type DelegationDecision =
  | { kind: 'none' }
  | { kind: 'blocked'; reason: string }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'delegate'; stage: DelegableStage; sources: DelegationSource[]; agent: string; capability: SupportedCapability }

const isDelegableStage = (stage: StageName): stage is DelegableStage => stage === 'test-plan' || stage === 'plan' || stage === 'implement'

// Документ зарегистрирован, если его стадия закрыта или пропущена как approved и у неё есть путь.
function registered(root: string, state: TaskState, name: StageName): string | undefined {
  const stage = state.stages.find(candidate => candidate.name === name)
  const approved = stage?.status === 'done' || (stage?.status === 'skipped' && stage.reason?.startsWith('approved:'))

  return approved && stage?.evidence ? resolve(root, stage.evidence) : undefined
}

// null — обязательного источника нет, стадию ведёт основной агент.
function requiredSources(input: DecideInput, stage: DelegableStage): DelegationSource[] | null {
  const { root, state, testPlan } = input
  const separate: DelegationSource[] = testPlan.mode === 'separate' ? [{ label: 'тест-план', path: resolve(root, testPlan.path) }] : []

  if (stage === 'test-plan') {
    const spec = registered(root, state, 'spec')
    return spec ? [{ label: 'спека', path: spec }] : null
  }
  if (stage === 'plan') {
    const bug = state.type === 'bug'
    const base = registered(root, state, bug ? 'diagnosis' : 'spec')
    return base ? [{ label: bug ? 'диагноз' : 'спека', path: base }, ...separate] : null
  }
  if (state.type === 'quick' || (input.method !== 'inline' && input.method !== 'sidecar-implement') || !input.planPath) return null

  const diagnosis = state.type === 'bug' ? registered(root, state, 'diagnosis') : undefined
  return [{ label: 'план', path: input.planPath }, ...separate, ...(diagnosis ? [{ label: 'диагноз', path: diagnosis }] : [])]
}

// Ключ flow.subagents: отсутствие равно true; не булево значение — ошибка, а не молчаливое включение.
function switchState(root: string): 'on' | 'off' | { reason: string } {
  let value: unknown
  try {
    value = section(loadDevConventions(root), 'flow').subagents
  } catch (error) {
    return { reason: `Не удалось прочитать настройки dev-conventions: ${error instanceof Error ? error.message : String(error)}.` }
  }
  if (value === undefined || value === true) return 'on'
  if (value === false) return 'off'

  return { reason: 'Ключ flow.subagents в dev-conventions должен быть true или false.' }
}

// Порядок R2: стадия и источники, затем запись агента, затем ключ flow.subagents. Агент не назван — решения нет.
export function decideDelegation(input: DecideInput): DelegationDecision {
  if (input.noSubagents || !input.agent || !isDelegableStage(input.stage)) return { kind: 'none' }

  const sources = requiredSources(input, input.stage)
  if (!sources) return { kind: 'none' }

  const capability = capabilityOf(input.capabilities ?? AGENT_CAPABILITIES, input.agent)
  if (!capability) return { kind: 'unavailable', reason: 'агент не описан в таблице возможностей.' }
  if (!capability.supported) return { kind: 'unavailable', reason: capability.reason }
  if (input.stage === 'implement' && input.method === 'sidecar-implement' && !capability.sidecarImplement) {
    return { kind: 'unavailable', reason: 'метод sidecar-implement не делегируется.' }
  }

  const config = switchState(input.root)
  if (config === 'off') return { kind: 'none' }
  if (config !== 'on') return { kind: 'blocked', reason: config.reason }

  return { kind: 'delegate', stage: input.stage, sources, agent: input.agent, capability }
}
