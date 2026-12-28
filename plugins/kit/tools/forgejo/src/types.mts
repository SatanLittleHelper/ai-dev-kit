export interface PullRequest {
  createdAt?: string
  mergedAt?: string
  number: number
  title: string
  body?: string
  author: string
  headRef: string
  headSha: string
  baseRef: string
  state: 'open' | 'closed'
  merged: boolean
  url: string
  conflicted: boolean
  updatedAt: string
  fromFork: boolean
}

export interface CiStatus {
  state: 'success' | 'failure' | 'pending' | 'none'
  failed: string[]
}

export interface CiChecks {
  state: CiStatus['state']
  checks: Array<{ name: string; url: string }>
}
export interface CiJob { id: number; name: string }
export interface CiStep { number: number; name: string; status: string }

export interface Comment {
  id: string
  author: string
  body: string
  createdAt: string
  path?: string
  line?: number
  commitSha?: string
  reviewId?: string
}

export interface Thread {
  id: string
  path?: string
  line?: number
  commitSha?: string
  comments: Comment[]
  resolved: boolean
}

export interface Review {
  id: string
  author: string
  state: 'approved' | 'changes' | 'comment' | 'pending'
  body: string
  commitSha: string
  submittedAt: string
  dismissed: boolean
}

export type MergeMethod = 'merge' | 'squash' | 'rebase'
export type Verdict = 'approve' | 'request-changes' | 'comment'

export interface ReviewDraft {
  verdict: Verdict
  body: string
  comments: Array<{ path: string; line: number; body: string; side?: 'new' | 'old'; endLine?: number }>
}

export interface PullDraft {
  base: string
  head: string
  title: string
  body: string
}

// Ответ ревьюеру: только в построчный тред. Общий комментарий и тело ревью — контекст, реплая в них нет.
export interface Reply {
  threadId: string
  body: string
}

export interface Repo {
  host: string
  owner: string
  repo: string
  scheme?: 'http' | 'https'
}

export interface HttpInit {
  method?: string
  headers?: Record<string, string>
  body?: string
}

export interface HttpResponse {
  status: number
  ok: boolean
  headers: Record<string, string>
  text: string
}

export type Http = (url: string, init?: HttpInit) => Promise<HttpResponse>

export interface ProviderDeps {
  repo: Repo
  token: string
  http: Http
  sleep: (ms: number, options?: { ref?: boolean }) => Promise<void>
  timeoutMs?: number
}

export class PublishUnknownError extends Error {}
// Сервер отказал в слиянии только из-за того, что ветка отстаёт от базовой.
export class OutdatedBranchError extends Error {}

export interface ReviewHistory { reviews: Review[]; threads: Thread[]; general: Comment[]; status: 'complete' | 'partial' | 'unavailable'; errors: string[] }

export interface ForgeProvider {
  listRecentPulls(): Promise<PullRequest[]>
  listCommits(number: number): Promise<{ sha: string; author: string; date: string }[]>
  listReviewHistory(number: number): Promise<ReviewHistory>
  currentUser(): Promise<string>
  listPulls(state: 'open' | 'closed'): Promise<PullRequest[]>
  findOpenPull(head: string): Promise<PullRequest | null>
  createPull(draft: PullDraft): Promise<{ number: number; url: string }>
  getPull(number: number): Promise<PullRequest>
  listPullFiles(number: number): Promise<string[]>
  getCiStatus(sha: string): Promise<CiStatus>
  getCiChecks(sha: string): Promise<CiChecks>
  listRunJobs(runNumber: number): Promise<CiJob[]>
  listJobSteps(jobId: number): Promise<CiStep[]>
  getStepLog(jobId: number, step: number): Promise<string>
  getPullDiff(number: number): Promise<string>
  listCommitDates(number: number): Promise<string>
  listReviews(number: number): Promise<Review[]>
  listThreads(number: number): Promise<{ threads: Thread[]; general: Comment[] }>
  publishReview(number: number, draft: ReviewDraft): Promise<{ url: string }>
  publishReplies(number: number, replies: Reply[]): Promise<void>
  hasProtectedFiles(): Promise<boolean>
  mergePull(number: number, method: MergeMethod, headSha: string, force?: boolean): Promise<void>
  isRepoAdmin(): Promise<boolean>
  pullRef(number: number): string
}
