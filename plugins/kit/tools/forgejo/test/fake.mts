import { OutdatedBranchError } from '../src/types.mts'
import type { MergeMethod, CiStatus, Comment, ForgeProvider, PullRequest, Reply, Review, ReviewDraft, Thread } from '../src/types.mts'

export interface FakeData {
  me: string
  history?: Record<number, import('../src/types.mts').ReviewHistory>
  pulls: PullRequest[]
  files?: Record<number, string[]>
  ci?: Record<string, CiStatus>
  reviews?: Record<number, Review[]>
  threads?: Record<number, { threads: Thread[]; general: Comment[] }>
  commitsError?: boolean
  getPullError?: boolean
  commitList?: Record<number, { sha: string; author: string; date: string }[]>
  commits?: Record<number, string>
  diffs?: Record<number, string>
  publishReviewError?: Error
  mergeError?: Error
  outdated?: boolean
  protectedFiles?: boolean
  publishRepliesError?: Error
  admin?: boolean
  ciChecks?: Record<string, import('../src/types.mts').CiChecks>
  runJobs?: Record<number, import('../src/types.mts').CiJob[]>
  jobSteps?: Record<number, import('../src/types.mts').CiStep[]>
  stepLogs?: Record<string, string>
  logError?: Error
}

export type FakeProvider = ForgeProvider & {
  merged: Array<{ number: number; method: MergeMethod; headSha: string; force?: true }>
  published: Array<{ number: number; draft: ReviewDraft }>
  replied: Array<{ number: number; replies: Reply[] }>
}

export function fakeProvider(data: FakeData): FakeProvider {
  const merged: FakeProvider['merged'] = []
  const published: FakeProvider['published'] = []
  const replied: FakeProvider['replied'] = []
  return {
    merged,
    published,
    replied,
    currentUser: async () => data.me,
    isRepoAdmin: async () => data.admin ?? false,
    hasProtectedFiles: async () => data.protectedFiles ?? false,
    listRecentPulls: async () => data.pulls,
    listCommits: async number => { if (data.commitsError) throw new Error('нет связи'); return data.commitList?.[number] ?? [] },
    listPulls: async state => data.pulls.filter(item => item.state === state),
    findOpenPull: async head => data.pulls.find(item => item.state === 'open' && item.headRef === head) ?? null,
    createPull: async () => ({ number: 1, url: 'fake://1' }),
    getPull: async number => {
      if (data.getPullError) throw new Error('нет связи')
      const found = data.pulls.find(item => item.number === number)
      if (!found) throw new Error(`PR ${number} не найден`)
      return found
    },
    listPullFiles: async number => data.files?.[number] ?? [],
    getCiStatus: async sha => data.ci?.[sha] ?? { state: 'none', failed: [] },
    getCiChecks: async sha => data.ciChecks?.[sha] ?? { state: 'none', checks: [] },
    listRunJobs: async runNumber => data.runJobs?.[runNumber] ?? [],
    listJobSteps: async jobId => data.jobSteps?.[jobId] ?? [],
    getStepLog: async (jobId, step) => {
      if (data.logError) throw data.logError
      return data.stepLogs?.[`${jobId}:${step}`] ?? ''
    },
    getPullDiff: async number => {
      const text = data.diffs?.[number]
      if (text === undefined) throw new Error(`дифф PR ${number} недоступен`)
      return text
    },
    listReviewHistory: async number => data.history?.[number] ?? ({ reviews: data.reviews?.[number] ?? [], ...(data.threads?.[number] ?? { threads: [], general: [] }), status: 'complete', errors: [] }),
    listReviews: async number => data.reviews?.[number] ?? [],
    listThreads: async number => data.threads?.[number] ?? { threads: [], general: [] },
    listCommitDates: async number => data.commits?.[number] ?? '',
    publishReview: async (number, draft) => {
      if (data.publishReviewError) throw data.publishReviewError
      published.push({ number, draft })
      return { url: `fake://${number}/review/${published.length}` }
    },
    publishReplies: async (number, replies) => {
      if (data.publishRepliesError) throw data.publishRepliesError
      replied.push({ number, replies })
    },
    mergePull: async (number, method, headSha, force) => {
      if (data.mergeError) throw data.mergeError
      if (data.outdated && !force) throw new OutdatedBranchError('ветка отстаёт')
      merged.push({ number, method, headSha, ...(force ? { force: true as const } : {}) })
    },
    pullRef: number => `refs/pull/${number}/head`,
  }
}
