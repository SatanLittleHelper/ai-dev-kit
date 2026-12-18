export type Branch = 'implement' | 'tests'

export interface Versions { spec: string; plan?: string; testPlan?: string }

export interface BranchResult { id: string; versions: Versions; valid: boolean }

export interface BranchState { status: 'idle' | 'running' | 'stopped' | 'done'; reason?: string; result?: BranchResult }

export type RunKind = 'unit' | 'screenshot' | 'integration' | 'e2e'

export interface RunEntry { kind: RunKind; command: string; outcome: 'passed' | 'failed' | 'skipped' | 'unavailable'; reason?: string }

export interface MergedRun { id: string; versions: Versions; state?: string; entries: RunEntry[]; finished: boolean; valid: boolean }

export interface Artifact { path: string; hash: string; versions: Versions }

export interface ParallelState {
  baseRevision?: string
  branches: Record<Branch, BranchState>
  run?: MergedRun
  artifacts?: Partial<Record<Branch, Artifact>>
  commands?: Partial<Record<RunKind, string>>
  rerun?: RunKind[]
  restored?: { stage: string; note: string }[]
  testNotApplicable?: { reason: string; testPlanHash: string }
}

export const emptyParallel = (): ParallelState => ({ branches: { implement: { status: 'idle' }, tests: { status: 'idle' } } })
