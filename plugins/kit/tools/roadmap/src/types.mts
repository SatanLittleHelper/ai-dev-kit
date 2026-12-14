export interface Range { min: number; max: number }
export interface Estimate { manual: Range; agent: Range }
export interface Problem { slug?: string; line?: number; step?: string; message: string }

export interface ParsedStep {
  id: string
  title: string
  checked: boolean
  line: number
  ticket?: string
  estimate?: Estimate
  dependsOn: string[]
  touches: string[]
}

export const STATUSES = [
  'not-started', 'spec-drafted', 'spec-validated', 'plan-drafted', 'implemented', 'closed',
] as const
export type Status = typeof STATUSES[number]

export interface StateStep {
  id: string
  title: string
  ticket: string
  dependsOn: string[]
  estimate?: (Estimate & { basis: string; actualDays: number | null }) | null
  stepFolder: string | null
  status: Status
  // Внешние ожидания шага («analyst», «PR #305»): не стадия жизненного цикла, ортогональное поле; пустой список — не ждёт.
  blockedBy?: string[]
  specPath: string | null
  testPlanPath: string | null
  planPath: string | null
}

export interface RoadmapState {
  feature: string
  roadmapPath: string
  updatedAt?: string
  steps: StateStep[]
}

export interface RunResult { code: number; stdout: string; stderr: string }
export type Runner = (command: string, args: string[], options?: { cwd?: string }) => RunResult
export interface Io { rename?: (from: string, to: string) => void }

export type Blocked = { result: 'blocked'; reason?: string; problems?: Problem[] }
type NeedsInput = { result: 'needs-input'; question: string; options: string[] }
type Ok<T> = { result: 'ok' } & T
export type CommandResponse<T extends object = object> = Ok<T> | Blocked | NeedsInput

export function ok<T extends object>(details: T): Ok<T> {
  return { ...details, result: 'ok' }
}

export function blocked(reason?: string, problems?: Problem[]): Blocked {
  return { result: 'blocked', ...(reason !== undefined && { reason }), ...(problems !== undefined && { problems }) }
}

export function needsInput(question: string, options: string[] = []): NeedsInput {
  return { result: 'needs-input', question, options }
}

export const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error)
