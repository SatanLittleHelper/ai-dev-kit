import { PARALLEL_STAGE_NAMES } from './parallel/route.mts'

export const STAGE_NAMES = ['ticket', 'in-progress', 'spec', 'test-plan', 'plan', 'implement', 'simplify', 'check', 'local-test', 'review', 'pr'] as const

// У бага разбор причины вместо спеки и передача без кода в конце.
export const BUG_STAGE_NAMES = ['ticket', 'in-progress', 'diagnosis', 'plan', 'implement', 'simplify', 'check', 'local-test', 'review', 'pr', 'handoff'] as const

// Лёгкий маршрут: без документных стадий spec, test-plan, plan.
export const QUICK_STAGE_NAMES = ['ticket', 'in-progress', 'implement', 'simplify', 'check', 'local-test', 'review', 'pr'] as const

export type StageName = (typeof STAGE_NAMES)[number] | (typeof BUG_STAGE_NAMES)[number] | (typeof PARALLEL_STAGE_NAMES)[number]

export type TaskType = 'bug' | 'task' | 'quick'

export const TASK_TYPES: readonly TaskType[] = ['bug', 'task', 'quick']

export const stageNamesFor = (type?: TaskType, route?: 'parallel'): readonly StageName[] => (type === 'bug' ? BUG_STAGE_NAMES : type === 'quick' ? QUICK_STAGE_NAMES : route === 'parallel' ? PARALLEL_STAGE_NAMES : STAGE_NAMES)

// Стадии, закрываемые согласованным документом: для них запоминается хеш файла.
export const DOCUMENT_STAGES: ReadonlySet<StageName> = new Set<StageName>(['spec', 'test-plan', 'plan', 'diagnosis'])

export type DocumentStageName = 'spec' | 'test-plan' | 'plan' | 'diagnosis'

export const isDocumentStage = (name: StageName): name is DocumentStageName => DOCUMENT_STAGES.has(name)

export const AGENT_STAGES: ReadonlySet<StageName> = new Set<StageName>(['implement', 'tests', 'merge', 'simplify', 'check', 'local-test'])

export type AgentStageName = 'implement' | 'tests' | 'merge' | 'simplify' | 'check' | 'local-test'

export const isAgentStage = (name: StageName): name is AgentStageName => AGENT_STAGES.has(name)

export const IMPLEMENT_METHODS = ['inline', 'subagent-driven-development', 'sidecar-implement'] as const

export type ImplementMethod = (typeof IMPLEMENT_METHODS)[number]
