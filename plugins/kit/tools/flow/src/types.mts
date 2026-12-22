import type { AgentStageName, DocumentStageName, ImplementMethod, StageName, TaskType } from './stages.mts'
import type { BugDecision } from './decision.mts'
import type { HistoryEntry } from './history.mts'
import type { RuleText } from './rules.mts'
import type { ParallelState } from './parallel/types.mts'
import type { Stack } from './stack.mts'

export type StageStatus = 'pending' | 'done' | 'skipped'

export interface Stage {
  name: StageName
  status: StageStatus
  reason?: string
  evidence?: string
  hash?: string
  removed?: string
}

export interface Disagreement { stage: DocumentStageName; target: string; note: string }

export interface TaskState {
  id: string
  type?: TaskType
  // Маршрут с параллельными ветками реализации и тестирования; у прежних задач поля нет.
  route?: 'parallel'
  parallel?: ParallelState
  // Тип ещё предстоит узнать из тикета; у задач, начатых раньше, поля нет и маршрут не меняется.
  detectType?: true
  decision?: BugDecision
  // Комментарий передачи: sending — исход публикации неизвестен, posted — опубликован.
  handoff?: { comment: 'sending' | 'posted' }
  method?: ImplementMethod
  tracker?: 'jira'
  jiraInstance?: string
  stepDir?: string
  stages: Stage[]
  session?: Session
  agent?: string
  reviews?: Partial<Record<DocumentStageName, ReviewProgress>>
  superseded?: { path: string; hash: string }[]
  drift?: Drift[]
  annotated?: DocumentStageName[]
  // Документы, закрытые без показа человеку с неснятыми замечаниями ревью: агент обязан сообщить их на ближайшем шаге с человеком.
  disagreements?: Disagreement[]
  restarts?: { from: StageName; reason: string; at: string }[]
  history?: HistoryEntry[]
}

// Согласованный документ изменён, пока шла работа над более поздним документом: хеш принимает только flow sync после его approved.
export interface Drift {
  stage: DocumentStageName
  path: string
  hash: string
  since: StageName
}

export interface ResetNotice {
  file: string
  reason: 'changed' | 'deleted'
  stages: StageName[]
}

export interface OkResponse {
  result: 'ok'
  task: string
  stages: Stage[]
  current: StageName | null
  active?: StageName[]
  completed: boolean
  type?: 'bug' | 'quick'
  instruction?: string
  reset?: ResetNotice
  drift?: { stage: DocumentStageName; file: string }[]
  disagreements?: Disagreement[]
}

export interface TimeTask {
  id: string
  found: true
  closeReady: boolean
  documents: Partial<Record<'spec' | 'testPlan' | 'plan', { path: string; hash: string }>>
  reason?: string
}

export interface TimeResponse {
  result: 'ok'
  task: TimeTask
  hours: number
  days: number
  gapHours: number
  approximate: true
  intervals: { counted: number; skipped: number }
}

export interface BlockedResponse {
  result: 'blocked'
  reason: string
  kind?: 'not-found' | 'ambiguous' | 'no-data' | 'error' | 'unavailable'
  task?: TimeTask | { found: false }
}

export interface NeedsInputResponse {
  result: 'needs-input'
  question: string
  options: string[]
}

export type TestPlanMode = { mode: 'separate'; path: string } | { mode: 'combined' } | { mode: 'none' }

export interface WorkPackage extends Partial<Delegation> {
  // Причина, по которой стадию не делегирует субагенту агент без поддержки.
  subagentsUnavailable?: string
  stage: DocumentStageName
  draftPath: string
  targetPath: string
  language: 'ru'
  stacks: Stack[]
  testPlan?: TestPlanMode
  rulesDir: string
  rules: RuleText[]
  instructions: string[]
}

// Делегирование стадии субагенту: задание ему и инструкции основному агенту.
export interface Delegation {
  subagentTask: string
  mainAgentInstructions: string[]
}

export interface PackageResponse {
  result: 'ok'
  task: string
  stage: DocumentStageName
  package: WorkPackage
  reset?: ResetNotice
}

export interface ValidResponse {
  result: 'ok'
  task: string
  stage: DocumentStageName
  valid: true
  taskCount?: number
  reset?: ResetNotice
}

export type SessionStage = DocumentStageName | 'review'

export interface AgentPackage extends Partial<Delegation> {
  subagentsUnavailable?: string
  stage: AgentStageName | 'review' | 'pr'
  evidencePath?: string
  method?: ImplementMethod
  instructions: string[]
}

export interface AgentPackageResponse {
  result: 'ok'
  task: string
  stage: AgentStageName | 'review' | 'pr'
  agentPackage: AgentPackage
  reset?: ResetNotice
}

export interface GuardResponse {
  result: 'guard'
  decision: 'allow' | 'deny'
  message?: string
}

export interface UsageResponse {
  result: 'ok'
  task: string
  usage: Partial<Record<DocumentStageName, unknown>>
  main: unknown
  byStage?: { stage: string | null; event: string; since: string; until: string; minutes: number; main: unknown }[]
}

export type FlowResponse = UsageResponse | GuardResponse | OkResponse | AgentPackageResponse | PackageResponse | ValidResponse | BlockedResponse | NeedsInputResponse | PendingResponse | DecisionResponse | ReviewFeedbackResponse | ReviewHandoffResponse | TimeResponse | { result: 'ok'; forgotten: string[] }

// Ответ команды с предупреждениями, накопленными за один вызов.
export type FlowOutput = FlowResponse & { warnings?: string[] }

export interface Session {
  sessionId?: string
  basis?: { path: string; hash: string | null }[]
  stage: SessionStage
  draft: string
  reviewView?: { path: string; hash: string }
  target: string
  resultFile: string
  draftHash: string
  status: 'open' | 'resolved' | 'stale' | 'closed'
  startedAt: string
  feedback?: string
  docReviewSkipped?: true
}

export interface PendingResponse {
  result: 'pending'
  backgroundReview?: true
  task: string
  stage: SessionStage
  draft: string
  review?: ReviewSummary
  reset?: ResetNotice
  instruction?: string
}

export type ReviewProgress = { draft: string; draftHash?: string | null } & (
  | { status: 'running' | 'done' | 'exhausted' }
  | { status: 'waiting'; jobId: string }
  | { status: 'finishing'; summary: ReviewSummary; reason: 'converged' | 'cap-hit' }
)

export interface ReviewSummary {
  iter: number
  max: number
  verdict: string
  converged: boolean
  blocking: number
  reportPath: string
}

interface DecisionContext {
  task: string
  stage: SessionStage
}

export type DecisionResponse = DecisionContext & (
  | { result: 'approved'; target: string; feedback?: string; instruction?: string; plannotatorSkipped?: true; docReviewSkipped?: true; disagreement?: true }
  | { result: 'annotated'; feedback: string; annotationCount?: number; instruction?: string }
  | { result: 'dismissed'; instruction?: string }
)

export interface ReviewHandoffResponse {
  result: 'review-handoff'
  agent: 'subagent'
  task: string
  stage: DocumentStageName
  iter: number
  promptPath: string
  reportPath: string
  instruction: string
}

export interface ReviewFeedbackResponse {
  result: 'review-feedback'
  task: string
  stage: DocumentStageName
  iter: number
  max: number
  verdict: string
  blocking: number
  reportPath: string
  instruction: string
}
