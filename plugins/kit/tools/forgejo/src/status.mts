import type { CiStatus, Comment, ForgeProvider, PullRequest, Review, Thread } from './types.mts'

export const PULL_LIMIT = 50
const PULL_CONCURRENCY = 4

export type Scenario = 'closed' | 'conflict' | 'ci-failed' | 'feedback' | 'none-own' | 'review' | 'recheck' | 'wait-author'
export type Status = 'влит' | 'закрыт' | 'конфликт' | 'упал CI' | 'есть замечания' | 'на проверке' | 'перепроверка' | 'готов к слиянию' | 'закройте диалоги' | 'ждём автора' | 'ждём ревью'

export const ACTIONABLE: readonly Scenario[] = ['feedback', 'conflict', 'ci-failed', 'review', 'recheck']

export interface PrData {
  pull: PullRequest
  me: string
  reviews: Review[]
  threads: Thread[]
  general: Comment[]
  ci: CiStatus
  latestCommitAt: string
  requiredApprovals?: number
}

export interface IntakeItem {
  id: string
  kind: 'thread' | 'issue' | 'review'
  // Общий комментарий и тело ревью не привязаны к строке: их читают для контекста, ответа они не требуют.
  contextOnly: boolean
  reviewId: string | null
  threadId: string | null
  path: string | null
  position: number | null
  commitId: string
  author: string
  quote: string
  stale: boolean
  disagree: boolean
  at: string
}

export interface ListRow {
  number: number
  title: string
  author: string
  isOwn: boolean
  headRef: string
  scenario: Scenario
  status: Status
  conflicted: boolean
  ci: CiStatus['state']
  failedChecks: string[]
  url: string
  activity: string
  baseRef: string
  approvals: number
  stackParent: number | null
  updatedAt: string
  unlocksMerge: boolean
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
// После такой тишины PR, которому мало одного моего шага, поднимается к тем, где мой шаг открывает слияние.
const STALE_MS = 2 * DAY_MS

// Короткий возраст последней активности: «5 мин», «3 ч», «2 дн»; без даты — пустая строка.
export function activityOf(updatedAt: string, now: number): string {
  const at = Date.parse(updatedAt)
  if (Number.isNaN(at)) return ''
  const age = Math.max(0, now - at)
  if (age < HOUR_MS) return `${Math.floor(age / MINUTE_MS)} мин`
  if (age < DAY_MS) return `${Math.floor(age / HOUR_MS)} ч`
  return `${Math.floor(age / DAY_MS)} дн`
}

// Сводка ревью-бота с вердиктом «Готово к мержу: 🟢 Да» — не замечание, даже если пришла позже моей активности.
const CLEAN_SUMMARY = /готово к мерж[а-яё]*[:*\s]*🟢\s*да/i

function same(a: string, b: string): boolean {
  return a !== '' && a.toLowerCase() === b.toLowerCase()
}

function lastOf(thread: Thread): Comment {
  return thread.comments[thread.comments.length - 1]
}

export function live(data: PrData): { reviews: Review[]; threads: Thread[] } {
  const drafts = new Set(data.reviews.filter(review => review.state === 'pending').map(review => review.id))
  return {
    reviews: data.reviews.filter(review => !drafts.has(review.id)),
    threads: data.threads.filter(thread => thread.comments.length > 0 && !drafts.has(thread.comments[0].reviewId ?? '')),
  }
}

// Незакрытый тред, где последнее моё слово свежее последнего коммита: автор ещё не отреагировал — пересматривать рано.
function myLastWordPending(data: PrData): boolean {
  const head = Date.parse(data.latestCommitAt)
  if (Number.isNaN(head)) return false
  return live(data).threads.some(thread => !thread.resolved && Date.parse(lastOf(thread).createdAt) > head && same(lastOf(thread).author, data.me))
}

export async function loadPr(provider: ForgeProvider, number: number, pull?: PullRequest, requiredApprovals = 1): Promise<PrData> {
  const [loaded, me, reviews, discussion] = await Promise.all([pull ?? provider.getPull(number), provider.currentUser(), provider.listReviews(number), provider.listThreads(number)])
  // Даты коммитов нужны только живым PR; закрытые не грузим, а сбой запроса деградируем в '' (fail-safe в myLastWordPending).
  const [ci, latestCommitAt] = loaded.state === 'open'
    ? await Promise.all([provider.getCiStatus(loaded.headSha), provider.listCommitDates(number).catch(() => '')])
    : [{ state: 'none' as const, failed: [] }, '']
  return { pull: loaded, me, reviews, threads: discussion.threads, general: discussion.general, ci, latestCommitAt, requiredApprovals }
}

export function intakeItems(data: PrData): IntakeItem[] {
  const { reviews, threads } = live(data)
  const { me } = data
  const myTimes = [
    ...[...threads.flatMap(thread => thread.comments), ...data.general].filter(comment => same(comment.author, me)).map(comment => Date.parse(comment.createdAt)),
    ...reviews.filter(review => same(review.author, me)).map(review => Date.parse(review.submittedAt)),
  ]
  const myLast = Math.max(-Infinity, ...myTimes)
  const later = (iso: string) => Date.parse(iso) > myLast

  const threadItems: IntakeItem[] = threads.filter(thread => !thread.resolved && !same(lastOf(thread).author, me)).map(thread => {
    const first = thread.comments[0]
    const commit = first.commitSha ?? ''
    return {
      id: `${first.reviewId ?? thread.id}/${first.id}`, kind: 'thread', contextOnly: false, reviewId: first.reviewId ?? null, threadId: thread.id, path: first.path ?? null,
      position: first.line ?? null, commitId: commit, author: lastOf(thread).author,
      quote: thread.comments.map(comment => `${comment.author}: ${comment.body}`).join('\n'), stale: commit !== data.pull.headSha,
      disagree: thread.comments.slice(0, -1).some(comment => same(comment.author, me)), at: lastOf(thread).createdAt,
    }
  })
  const issueItems: IntakeItem[] = data.general.filter(comment => !same(comment.author, me) && later(comment.createdAt) && !CLEAN_SUMMARY.test(comment.body)).map(comment => ({
    id: `issue/${comment.id}`, kind: 'issue', contextOnly: true, reviewId: null, threadId: null, path: null, position: null, commitId: '',
    author: comment.author, quote: comment.body, stale: false, disagree: false, at: comment.createdAt,
  }))
  const reviewItems: IntakeItem[] = reviews
    .filter(review => (review.state === 'changes' || review.state === 'comment') && review.body.trim() && !same(review.author, me) && later(review.submittedAt))
    .map(review => ({
      id: `review/${review.id}`, kind: 'review', contextOnly: true, reviewId: review.id, threadId: null, path: null, position: null, commitId: review.commitSha,
      author: review.author, quote: review.body, stale: false, disagree: false, at: review.submittedAt,
    }))
  return [...threadItems, ...issueItems, ...reviewItems]
}

// Замечания, по которым работаем и отвечаем: только построчные треды.
export const answerableItems = <T extends { contextOnly: boolean }>(items: readonly T[]): T[] => items.filter(item => !item.contextOnly)

// Непривязанный текст ревьюера (общий комментарий под PR, тело ревью): читаем для контекста, не отвечаем.
export const contextOnlyItems = <T extends { contextOnly: boolean }>(items: readonly T[]): T[] => items.filter(item => item.contextOnly)

function latestMine(reviews: Review[], me: string): Review | undefined {
  return reviews.filter(review => same(review.author, me)).sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt)).at(-1)
}

export function scenarioOf(data: PrData): Scenario {
  if (data.pull.state === 'closed') return 'closed'
  if (same(data.pull.author, data.me)) {
    if (intakeItems(data).length > 0) return 'feedback'
    if (data.pull.conflicted) return 'conflict'
    return data.ci.state === 'failure' ? 'ci-failed' : 'none-own'
  }

  const { reviews, threads } = live(data)
  const last = latestMine(reviews, data.me)
  if (!last) return 'review'
  if (approversOf(data).some(author => same(author, data.me))) return 'wait-author'
  if (last.state === 'approved' && !last.dismissed) return 'wait-author'
  if (last.dismissed) return 'recheck'
  if (last.commitSha !== data.pull.headSha) return myLastWordPending(data) ? 'wait-author' : 'recheck'
  const reviewedAt = Date.parse(last.submittedAt)
  const answered = threads.some(thread => thread.comments.some(comment => same(comment.author, data.me)) && same(lastOf(thread).author, data.pull.author) && Date.parse(lastOf(thread).createdAt) > reviewedAt)
  return answered ? 'recheck' : 'wait-author'
}

function activeReviews(data: PrData): Review[] {
  const latest = new Map<string, Review>()
  for (const review of [...live(data).reviews].sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt))) latest.set(review.author.toLowerCase(), review)
  return [...latest.values()].filter(review => !review.dismissed)
}

// Замечания ревьюера: его тред, запрос изменений или комментарий-ревью с текстом, кроме чистой сводки бота.
function hasRemarks(data: PrData, author: string): boolean {
  const { reviews, threads } = live(data)
  return threads.some(thread => same(thread.comments[0].author, author)) ||
    reviews.some(review => same(review.author, author) && (review.state === 'changes' || (review.state === 'comment' && review.body.trim() !== '' && !CLEAN_SUMMARY.test(review.body))))
}

// Forgejo сбрасывает апрув после новых коммитов, даже если это правки по чужим замечаниям. Такой апрув остаётся в силе,
// пока у апрувера нет своих открытых тредов. Содержимое новых коммитов не проверяется.
function survivesDismissal(data: PrData, approval: Review): boolean {
  if (approval.commitSha === data.pull.headSha) return false
  const { reviews, threads } = live(data)
  if (threads.some(thread => !thread.resolved && same(thread.comments[0].author, approval.author))) return false
  return [...reviews, ...threads.map(thread => thread.comments[0])]
    .some(({ author }) => !same(author, approval.author) && !same(author, data.pull.author) && hasRemarks(data, author))
}

// Авторы действующих апрувов: решает последний вердикт ревьюера (approve или запрос изменений), комментарии после него не в счёт.
function approversOf(data: PrData): string[] {
  const latest = new Map<string, Review>()
  const verdicts = live(data).reviews.filter(review => review.state === 'approved' || review.state === 'changes')
  for (const review of [...verdicts].sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt))) latest.set(review.author.toLowerCase(), review)
  return [...latest.values()]
    .filter(review => review.state === 'approved' && !same(review.author, data.pull.author) && (!review.dismissed || survivesDismissal(data, review)))
    .map(review => review.author)
}

function enoughApprovals(data: PrData): boolean {
  return approversOf(data).length >= (data.requiredApprovals ?? 1)
}

// Родитель в стеке — открытый PR из ветки этого же репозитория, чья head-ветка равна base этого PR. PR из форков родителями не считаются.
export function stackParentOf(pull: PullRequest, pulls: readonly PullRequest[]): number | null {
  return pull.state !== 'open' ? null : pulls.find(other => other.number !== pull.number && other.state === 'open' && !other.fromFork && other.headRef === pull.baseRef)?.number ?? null
}

const ISSUE_KEY_IN_TEXT = /(?<![A-Z0-9_])[A-Z][A-Z0-9_]*-\d+(?![A-Z0-9_])/g

// Ключи задач (ABC-123) в ветке и заголовке PR; формат тот же, что в tools/jira/src/issue-key.mts.
export function issueKeysOf(pull: PullRequest): string[] {
  return [pull.headRef, pull.title].flatMap(text => text.match(ISSUE_KEY_IN_TEXT) ?? [])
}

// Открытые PR, лежащие в стеке выше этого (прямые и дальние дети по цепочке head → base), по возрастанию номера.
// Если у слитого PR есть ключ задачи, остаются только PR той же задачи: стек часто собран из PR разных задач, и они не мешают закрыть эту.
// Цепочку при этом проходим через все PR, чтобы дети чужого PR не терялись. Без ключа у слитого PR отдаём весь стек.
export function stackDescendantsOf(pull: PullRequest, pulls: readonly PullRequest[]): number[] {
  const found = new Map<number, PullRequest>()
  const heads = [pull.headRef]
  while (heads.length > 0) {
    const head = heads.pop() as string
    for (const other of pulls) {
      if (other.number === pull.number || other.state !== 'open' || other.fromFork || other.baseRef !== head || found.has(other.number)) continue
      found.set(other.number, other)
      heads.push(other.headRef)
    }
  }
  const keys = issueKeysOf(pull)
  const sameTask = (other: PullRequest): boolean => keys.length === 0 || issueKeysOf(other).some(key => keys.includes(key))
  return [...found.values()].filter(sameTask).map(other => other.number).sort((a, b) => a - b)
}

// Апрувов не меньше порога, CI не красный, без конфликта и без запроса изменений; открытые диалоги здесь не учитываются.
function approvedAndClean(data: PrData): boolean {
  const active = activeReviews(data)
  return !data.pull.conflicted && data.ci.state !== 'failure' && enoughApprovals(data) && !active.some(review => review.state === 'changes')
}

function readyToMerge(data: PrData): boolean {
  return approvedAndClean(data) && live(data).threads.every(thread => thread.resolved)
}

// Обход для администратора: апрув и диалоги не требуются, но конфликт, красный CI, запрос изменений, закрытый PR и родитель в стеке по-прежнему блокируют.
export function mergeableWithoutApproval(data: PrData, stackParent: number | null): boolean {
  return data.pull.state === 'open' && !data.pull.merged && !data.pull.conflicted && data.ci.state !== 'failure' && stackParent === null && !activeReviews(data).some(review => review.state === 'changes')
}

// Мой шаг открывает слияние: после моего апрува или правки своего PR ждать больше некого.
// PR с родителем в стеке не в счёт — влить его всё равно нельзя.
function unlocksMerge(data: PrData, scenario: Scenario, status: Status, stackParent: number | null): boolean {
  if (stackParent !== null) return false
  const others = (author: string): boolean => !same(author, data.me)
  const changesRequested = activeReviews(data).some(review => review.state === 'changes' && others(review.author))
  if (same(data.pull.author, data.me)) {
    const myFix = scenario === 'feedback' || scenario === 'conflict' || scenario === 'ci-failed' || status === RESOLVE
    return myFix && !changesRequested && enoughApprovals(data)
  }
  if (scenario !== 'review' && scenario !== 'recheck') return false
  const openThreads = live(data).threads.some(thread => !thread.resolved && others(thread.comments[0].author))
  return !data.pull.conflicted && data.ci.state !== 'failure' && !changesRequested && !openThreads &&
    approversOf(data).filter(others).length + 1 >= (data.requiredApprovals ?? 1)
}

const READY: Status = 'готов к слиянию'
const RESOLVE: Status = 'закройте диалоги'

function depthOf(row: ListRow, byNumber: ReadonlyMap<number, ListRow>): number {
  const seen = new Set<number>([row.number])
  let depth = 0
  for (let parent = row.stackParent; parent !== null && !seen.has(parent); parent = byNumber.get(parent)?.stackParent ?? null) {
    seen.add(parent)
    depth++
  }
  return depth
}

export function statusOf(data: PrData, scenario: Scenario): Status {
  if (scenario === 'closed') return data.pull.merged ? 'влит' : 'закрыт'
  if (scenario === 'feedback') return 'есть замечания'
  if (scenario === 'conflict') return 'конфликт'
  if (scenario === 'ci-failed') return 'упал CI'
  if (scenario === 'review') return 'на проверке'
  if (scenario === 'recheck') return 'перепроверка'
  if (readyToMerge(data)) return READY
  // Свой PR уже одобрен, но слиянию мешают открытые диалоги: закрыть их может только сам автор вручную, ревьюеры тут ни при чём.
  if (scenario === 'none-own' && approvedAndClean(data)) return RESOLVE
  // Мой апрув есть, но порог не набран и изменений никто не просил — ждём не автора, а второго ревьюера.
  const shortOfApprovals = !enoughApprovals(data) && approversOf(data).some(author => same(author, data.me)) && !activeReviews(data).some(review => review.state === 'changes')
  return scenario === 'wait-author' && !shortOfApprovals ? 'ждём автора' : 'ждём ревью'
}

export async function pullRows(provider: ForgeProvider, now: number = Date.now(), requiredApprovals = 1): Promise<{ rows: ListRow[]; truncated: boolean }> {
  const pulls = await provider.listPulls('open')
  const rows: ListRow[] = []
  for (let at = 0; at < pulls.length; at += PULL_CONCURRENCY) {
    const batch = await Promise.all(pulls.slice(at, at + PULL_CONCURRENCY).map(async pull => {
      const data = await loadPr(provider, pull.number, pull, requiredApprovals)
      const scenario = scenarioOf(data)
      const status = statusOf(data, scenario)
      const stackParent = stackParentOf(pull, pulls)
      return {
        number: pull.number, title: pull.title, author: pull.author, isOwn: same(pull.author, data.me), headRef: pull.headRef, scenario, status,
        conflicted: pull.conflicted, ci: data.ci.state, failedChecks: data.ci.failed, url: pull.url, activity: activityOf(pull.updatedAt, now),
        baseRef: pull.baseRef, approvals: approversOf(data).length, stackParent,
        updatedAt: pull.updatedAt, unlocksMerge: unlocksMerge(data, scenario, status, stackParent),
      }
    }))
    rows.push(...batch)
  }
  return { rows: stackOrder(rows, now), truncated: pulls.length >= PULL_LIMIT }
}

const idleOf = (row: ListRow, now: number): number => {
  const at = Date.parse(row.updatedAt)
  return Number.isNaN(at) ? 0 : now - at
}

// Ярус строки «требует действия». Мои PR всегда выше чужих: слить сейчас, починить красный CI или конфликт (без этого PR
// дальше не двинется), мой шаг открывает слияние (или PR застоялся), остальное. Чужие: открывают слияние или застоялись, остальное.
function tierOf(row: ListRow, now: number): number {
  const urgent = row.unlocksMerge || idleOf(row, now) >= STALE_MS
  if (!row.isOwn) return urgent ? 4 : 5
  if (row.status === READY && row.stackParent === null) return 0
  if (row.ci === 'failure' || row.conflicted) return 1
  return urgent ? 2 : 3
}

// Сначала группа «требует действия», затем «ждёт других». Стек внутри группы идёт цепочкой от корня к потомкам, а не россыпью:
// PR, который можно влить только после родителя, не поднимается выше него. Цепочка берёт лучший ярус и самую долгую тишину своих PR.
// Цепочка с чужим конфликтом в корне уходит в конец группы: пока автор его не решит, влить из неё нечего. Если в ней есть мой PR, она не опускается.
function stackOrder(rows: readonly ListRow[], now: number): ListRow[] {
  const byNumber = new Map(rows.map(row => [row.number, row]))
  const depth = new Map(rows.map(row => [row.number, depthOf(row, byNumber)]))
  const rootOf = (row: ListRow): number => {
    const seen = new Set<number>([row.number])
    let current = row
    while (current.stackParent !== null) {
      const parent = byNumber.get(current.stackParent)
      if (!parent || seen.has(parent.number)) break
      seen.add(parent.number)
      current = parent
    }
    return current.number
  }
  const order = (group: readonly ListRow[], tier: (row: ListRow) => number): ListRow[] => {
    const chains = new Map<number, ListRow[]>()
    for (const row of group) {
      const root = rootOf(row)
      chains.set(root, [...(chains.get(root) ?? []), row])
    }
    return [...chains.entries()]
      .map(([root, unsorted]) => ({ root, members: [...unsorted].sort((a, b) => (depth.get(a.number) ?? 0) - (depth.get(b.number) ?? 0) || a.number - b.number) }))
      .map(({ root, members }) => ({
        root,
        members,
        blocked: members[0].conflicted && members.every(row => !row.isOwn),
        tier: Math.min(...members.map(tier)),
        idle: Math.max(...members.map(row => idleOf(row, now))),
      }))
      .sort((a, b) => Number(a.blocked) - Number(b.blocked) || a.tier - b.tier || b.idle - a.idle || a.root - b.root)
      .flatMap(chain => chain.members)
  }
  return [...order(rows.filter(isDue), row => tierOf(row, now)), ...order(rows.filter(row => !isDue(row)), row => row.isOwn ? 0 : 1)]
}

// «Требует действия»: сценарий из ACTIONABLE, свой PR с открытыми диалогами при готовом остальном, а также свой PR, который уже можно влить (готов и не стоит на открытом родителе): слить его — действие пользователя.
export function isDue(row: ListRow): boolean {
  return ACTIONABLE.includes(row.scenario) || (row.isOwn && row.status === RESOLVE) || (row.isOwn && row.status === READY && row.stackParent === null)
}

export function groupRows(rows: readonly ListRow[]): { due: ListRow[]; waiting: ListRow[] } {
  return { due: rows.filter(isDue), waiting: rows.filter(row => !isDue(row)) }
}

export type Action = 'merge' | 'merge-blocked' | 'open-review' | 'review-session' | 'triage' | 'overview'

export interface Route {
  number: number
  url: string
  isOwn: boolean
  scenario: Scenario
  status: Status
  ci: CiStatus['state']
  baseRef: string
  headSha: string
  stackParent: number | null
  action: Action
  mergeableWithoutApproval: boolean
  offerWithoutApproval: boolean
}

// TODO(remove-flag): features.forgejoPrReview — убрать флаг после отладки (параметр reviewSession и ветка review-session)
export function actionOf(scenario: Scenario, status: Status, isOwn: boolean, stackParent: number | null, reviewSession = false): Action {
  if (status === READY) return stackParent === null ? 'merge' : 'merge-blocked'
  if (isOwn) return scenario === 'feedback' || scenario === 'conflict' || scenario === 'ci-failed' ? 'triage' : 'overview'
  if (scenario === 'review' || scenario === 'recheck') return reviewSession ? 'review-session' : 'open-review'
  return 'overview'
}

export async function routeOf(provider: ForgeProvider, number: number, options: { reviewSession?: boolean; requiredApprovals?: number } = {}): Promise<Route> {
  const [data, pulls] = await Promise.all([loadPr(provider, number, undefined, options.requiredApprovals), provider.listPulls('open')])
  const scenario = scenarioOf(data)
  const status = statusOf(data, scenario)
  const isOwn = same(data.pull.author, data.me)
  const stackParent = stackParentOf(data.pull, pulls)
  const action = actionOf(scenario, status, isOwn, stackParent, options.reviewSession === true)
  const canBypassApproval = mergeableWithoutApproval(data, stackParent)
  const isAdmin = (canBypassApproval || action === 'review-session') && await provider.isRepoAdmin()
  const bypass = canBypassApproval && isAdmin
  const allowedAction = action === 'review-session' && !isAdmin ? 'open-review' : action
  return { number, url: data.pull.url, isOwn, scenario, status, ci: data.ci.state, baseRef: data.pull.baseRef, headSha: data.pull.headSha, stackParent, action: allowedAction, mergeableWithoutApproval: bypass, offerWithoutApproval: bypass && isOwn }
}
