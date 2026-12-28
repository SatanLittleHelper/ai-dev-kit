import { createClient, PAGE_LIMIT } from './client.mts'
import {
  EVENTS, REVIEW_STATES, login, parseThreadKey, toCiChecks, toCiStatus, toGeneralComment, toPull, toReview, toThreads,
} from './mappers.mts'
import type { RawCombinedStatus, RawIssueComment, RawPull, RawReview, RawReviewComment } from './mappers.mts'
import { reviewCommentBody } from './review/format.mts'
import { OutdatedBranchError, PublishUnknownError } from './types.mts'
import type { CiJob, CiStep, ForgeProvider, ProviderDeps, Review } from './types.mts'

const RECONCILE_ATTEMPTS = 3
const RECONCILE_PAUSE_MS = 5000
// Forgejo проверяет защиту ветки по порядку: статус-чеки, апрувы, запрошенные изменения, запросы ревью, затем отставание.
// Значит, этот текст отказа гарантирует, что всё перед ним пройдено (дальше только защищённые файлы).
const OUTDATED_REASON = 'The head branch is behind the base branch'

// Сервер явно отклонил запрос (4xx кроме 408): ничего не применено, ошибку можно показать как есть.
function rejectedByServer(error: unknown): boolean {
  const { status } = error as { status?: number }
  return status !== undefined && status < 500 && status !== 408
}

export function createForgejo(deps: ProviderDeps): ForgeProvider {
  const { repoPath, call, paged, pagedPartial, text } = createClient(deps)
  const me: { value?: Promise<string> } = {}

  const rawReviews = (number: number) => paged<RawReview>(`${repoPath}/pulls/${number}/reviews`)

  const rawCommits = (number: number) => paged<{ sha: string; author: { login: string } | null; commit: { committer: { date: string } } }>(`${repoPath}/pulls/${number}/commits`)

  const currentUser = (): Promise<string> => (me.value ??= call('GET', '/user').then(user => (user as { login: string }).login).catch(error => {
    me.value = undefined
    throw error
  }))

  const admin: { value?: Promise<boolean> } = {}

  const isRepoAdmin = (): Promise<boolean> => (admin.value ??= call('GET', repoPath)
    .then(repo => (repo as { permissions?: { admin?: boolean } } | null)?.permissions?.admin === true))

  const reconcile = async (number: number, before: Set<number>, author: string, body: string): Promise<string | undefined> => {
    for (let attempt = 0; attempt < RECONCILE_ATTEMPTS; attempt++) {
      if (attempt > 0) await deps.sleep(RECONCILE_PAUSE_MS)
      const reviews = await rawReviews(number).catch(() => undefined)
      const found = reviews?.filter(review => !before.has(review.id) && login(review.user).toLowerCase() === author && (review.body ?? '') === body).at(-1)
      if (found) return found.html_url ?? ''
    }
    return undefined
  }

  return {
    currentUser,
    isRepoAdmin,
    listRecentPulls: async () => {
      const found: RawPull[] = []
      for (let page = 1; page <= 4; page++) {
        const items = (await call('GET', `${repoPath}/pulls?state=all&sort=recentupdate&page=${page}&limit=${PAGE_LIMIT}`)) as RawPull[]
        found.push(...items)
        if (items.length < PAGE_LIMIT) break
      }
      return found.map(toPull)
    },
    listCommits: async number => (await rawCommits(number))
      .map(item => ({ sha: item.sha, author: login(item.author), date: item.commit.committer.date })),
    listPulls: async state => ((await call('GET', `${repoPath}/pulls?state=${state}&page=1&limit=${PAGE_LIMIT}`)) as RawPull[]).map(toPull),
    findOpenPull: async head => {
      const name = `${deps.repo.owner}/${deps.repo.repo}`.toLowerCase()
      const pulls = await paged<RawPull>(`${repoPath}/pulls?state=open`)
      const candidates = pulls.filter(pull => pull.head?.ref === head)
      const found = candidates.find(pull => pull.head.repo?.full_name?.toLowerCase() === name)
      if (found) return toPull(found)
      if (candidates.some(pull => !pull.head.repo?.full_name)) {
        throw new Error('не удалось определить репозиторий head для открытого PR')
      }
      return null
    },
    createPull: async draft => {
      try {
        const posted = (await call('POST', `${repoPath}/pulls`, draft)) as Partial<RawPull> | null
        if (typeof posted?.number !== 'number' || !Number.isInteger(posted.number) || posted.number < 1 ||
            typeof posted.html_url !== 'string' || !posted.html_url.trim()) {
          throw new Error('сервер не вернул номер и URL PR')
        }
        return { number: posted.number, url: posted.html_url }
      } catch (error) {
        if (rejectedByServer(error)) throw error
        const reason = error instanceof SyntaxError ? 'сервер вернул невалидный JSON' : (error as Error).message
        throw new PublishUnknownError(`${reason}; статус создания PR неизвестен — проверьте ветку через pr find перед повтором`)
      }
    },
    getPull: async number => toPull((await call('GET', `${repoPath}/pulls/${number}`)) as RawPull),
    listPullFiles: async number => (await paged<{ filename: string }>(`${repoPath}/pulls/${number}/files`)).map(file => file.filename),
    getCiStatus: async sha => toCiStatus((await call('GET', `${repoPath}/commits/${sha}/status`)) as RawCombinedStatus),
    getCiChecks: async sha => toCiChecks((await call('GET', `${repoPath}/commits/${sha}/status`)) as RawCombinedStatus),
    listRunJobs: async runNumber => {
      const found = (await call('GET', `${repoPath}/actions/runs?run_number=${runNumber}`)) as { workflow_runs?: Array<{ id: number; index_in_repo: number }> }
      const run = found.workflow_runs?.find(item => item.index_in_repo === runNumber)
      if (!run) return []
      const jobs = (await call('GET', `${repoPath}/actions/runs/${run.id}/jobs`)) as CiJob[]
      return jobs.map(({ id, name }) => ({ id, name }))
    },
    listJobSteps: async jobId => (((await call('GET', `${repoPath}/actions/jobs/${jobId}`)) as { steps?: CiStep[] }).steps ?? [])
      .map(({ number, name, status }) => ({ number, name, status })),
    getStepLog: async (jobId, step) => text(`${repoPath}/actions/jobs/${jobId}/logs?step=${step}`),
    getPullDiff: async number => text(`${repoPath}/pulls/${number}.diff`),
    // Дата самого свежего коммита PR (committer date): обновление ветки — любое, включая merge из base.
    listCommitDates: async number => {
      const commits = await rawCommits(number)
      const dates = commits.map(commit => commit.commit.committer.date).filter(date => !Number.isNaN(Date.parse(date)))
      return dates.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? ''
    },
    listReviews: async number => (await rawReviews(number)).map(toReview).filter((review): review is Review => review !== null),
    listReviewHistory: async number => {
      const [reviews, general] = await Promise.all([
        pagedPartial<RawReview>(`${repoPath}/pulls/${number}/reviews`),
        pagedPartial<RawIssueComment>(`${repoPath}/issues/${number}/comments`),
      ])
      // Комментарии ревью не постраничны: endpoint игнорирует page и не отдаёт x-total-count, paged зациклится.
      const pages = await Promise.all(reviews.items.filter(r => REVIEW_STATES[r.state]).map(r => call('GET', `${repoPath}/pulls/${number}/reviews/${r.id}/comments`).then(
        data => ({ items: (data ?? []) as RawReviewComment[], error: null }),
        (error: unknown) => ({ items: [] as RawReviewComment[], error: String(error) }),
      )))
      const comments = pages.flatMap(p => p.items)
      const errors = [reviews.error, general.error, ...pages.map(p => p.error)].filter((e): e is string => e !== null)
      const available = !reviews.error || reviews.items.length > 0 || !general.error || general.items.length > 0 || pages.some(p => !p.error || p.items.length > 0)
      return { reviews: reviews.items.map(toReview).filter((r): r is Review => r !== null), threads: toThreads(comments), general: general.items.map(toGeneralComment), status: !available ? 'unavailable' : errors.length ? 'partial' : 'complete', errors }
    },
    listThreads: async number => {
      const reviews = (await rawReviews(number)).filter(review => REVIEW_STATES[review.state])
      const comments = (await Promise.all(reviews.map(review => call('GET', `${repoPath}/pulls/${number}/reviews/${review.id}/comments`)))).flat() as RawReviewComment[]
      const general = await paged<RawIssueComment>(`${repoPath}/issues/${number}/comments`)
      return { threads: toThreads(comments), general: general.map(toGeneralComment) }
    },
    publishReview: async (number, draft) => {
      const body = {
        body: draft.body,
        event: EVENTS[draft.verdict],
        // Диапазон привязывается к последней строке; начало диапазона уходит в текст.
        comments: draft.comments.map(c => ({
          path: c.path,
          [c.side === 'old' ? 'old_position' : 'new_position']: c.endLine ?? c.line,
          body: reviewCommentBody(c),
        })),
      }
      const before = new Set((await rawReviews(number)).map(review => review.id))
      const author = (await currentUser()).toLowerCase()
      try {
        const posted = (await call('POST', `${repoPath}/pulls/${number}/reviews`, body)) as { html_url?: string }
        return { url: posted.html_url ?? '' }
      } catch (error) {
        if ((error as { status?: number }).status !== undefined) throw error
        const url = await reconcile(number, before, author, draft.body)
        if (url !== undefined) return { url }
        throw new PublishUnknownError(`${(error as Error).message}; статус публикации неизвестен — проверьте PR ${number} перед повтором`)
      }
    },
    publishReplies: async (number, replies) => {
      const targets = replies.map(reply => {
        const thread = parseThreadKey(reply.threadId)
        if (!thread) throw new Error(`неизвестный тред ${reply.threadId}`)
        return { reply, thread }
      })
      for (const [index, { reply, thread }] of targets.entries()) {
        try {
          await call('POST', `${repoPath}/pulls/${number}/reviews/${thread.reviewId}/comments`, { path: thread.path, new_position: thread.line, body: reply.body })
        } catch (error) {
          const message = `${(error as Error).message}; уже отправлено ${index} из ${replies.length}`
          if ((error as { status?: number }).status === undefined) {
            throw new PublishUnknownError(`${message}; статус публикации неизвестен — проверьте PR ${number} перед повтором: текущий ответ мог быть отправлен`)
          }
          throw new Error(message)
        }
      }
    },
    hasProtectedFiles: async () => ((await call('GET', `${repoPath}/branch_protections`)) as Array<{ protected_file_patterns?: string }>)
      .some(rule => Boolean(rule.protected_file_patterns)),
    mergePull: async (number, method, headSha, force = false) => {
      try {
        await call('POST', `${repoPath}/pulls/${number}/merge`, { Do: method, head_commit_id: headSha, delete_branch_after_merge: true, ...(force ? { force_merge: true } : {}) })
      } catch (error) {
        if (!force && rejectedByServer(error) && (error as Error).message.includes(OUTDATED_REASON)) throw new OutdatedBranchError((error as Error).message)
        if (rejectedByServer(error)) throw error
        throw new PublishUnknownError(`${(error as Error).message}; статус слияния неизвестен — проверьте PR ${number} через pr get перед повтором`)
      }
    },
    pullRef: number => `refs/pull/${number}/head`,
  }
}
