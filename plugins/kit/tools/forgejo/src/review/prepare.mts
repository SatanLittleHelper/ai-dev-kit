import { readDevConventions } from '../devconv.mts'
import type { ConfigReader } from '../devconv.mts'
import type { Comment, ForgeProvider, Review, ReviewHistory, Thread } from '../types.mts'
import { settingsFrom } from './classify.mts'
import type { Category } from './classify.mts'
import { CONTEXT_NOTE_PREFIX } from './session.mts'
import { filterPatch, touches, selectReviewFiles } from './filter-patch.mts'
import type { HiddenFile } from './filter-patch.mts'

export interface Shell {
  readFile: ConfigReader
  writeFile?(path: string, text: string): void
  git?(args: string[]): { code: number; stdout: string }
}

export interface PrepareOptions {
  show: Category[]
  full: boolean
  checkout?: boolean
}

export interface HeadInfo {
  ref: string
  sha: string
  switched: boolean
  branch: string | null
}

export interface ThreadSummary {
  id: string
  path: string | null
  line: number | null
  state: 'closed' | 'author-replied' | 'no-reply'
  authorReply: string | null
}

export interface Seed {
  filePath: string
  lineStart: number
  lineEnd: number
  side: 'new'
  text: string
  source: 'claude-context'
}

export interface PrepareResult {
  number: number
  headSha: string
  head: HeadInfo
  mode: 'full' | 'incremental'
  baseSha: string | null
  contextReduced: boolean
  warnings: string[]
  patchPath: string
  fullPatchPath: string
  hiddenByReview: string[]
  history: Omit<ReviewHistory, 'threads'> & { threads: Array<Thread & { position: 'current' | 'outdated' | 'unknown' }> }
  seedsPath: string | null
  title: string
  hidden: HiddenFile[]
  hiddenAll: boolean
  threads: ThreadSummary[]
  seeds: Seed[]
}

// Файлы, которые меняли собственные коммиты ветки между `baseSha` и `headSha`.
// Прямое сравнение `baseSha..headSha` захватывает и всё влитое в ветку из базовой
// ветки, поэтому берём только first-parent историю без мержей.
function branchFiles(git: NonNullable<Shell['git']>, baseSha: string, headSha: string): string[] | null {
  const log = git(['log', '--no-merges', '--first-parent', '--name-only', '--pretty=format:', '-z', `${baseSha}..${headSha}`])
  if (log.code !== 0) return null
  return [...new Set(log.stdout.split('\0').filter(Boolean))]
}

// Полный дифф PR локальным git: левый операнд — merge-base с базовой веткой, правый — head PR.
function localDiff(shell: Shell, pullRef: string, baseRef: string, headSha: string, context: number): string | null {
  const git = shell.git
  if (!git) return null
  if (git(['fetch', 'origin', baseRef]).code !== 0 || git(['fetch', 'origin', pullRef]).code !== 0) return null
  const fetched = git(['rev-parse', '--verify', 'FETCH_HEAD'])
  if (fetched.code !== 0) return null
  checkHead(headSha, fetched.stdout.trim())
  const left = git(['merge-base', `origin/${baseRef}`, headSha]).stdout.trim()
  if (!left) return null
  const diff = git(['diff', `-U${context}`, left, headSha])
  return diff.code === 0 ? diff.stdout : null
}

function checkHead(expected: string, actual: string): void {
  if (expected !== actual) throw new Error('ветка PR обновилась во время подготовки дифа. Повторите pr session prepare.')
}

const same = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase()

// Моё последнее отправленное и не отозванное ревью.
function lastSentReview(reviews: readonly Review[], me: string): Review | undefined {
  return reviews
    .filter(item => same(item.author, me) && item.state !== 'pending' && !item.dismissed)
    .sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt))
    .at(-1)
}

function knownCommit(shell: Shell, sha: string): boolean {
  return shell.git?.(['cat-file', '-e', `${sha}^{commit}`]).code === 0
}

function summaryOf(thread: Thread, me: string): ThreadSummary {
  const last = thread.comments.at(-1) as Comment
  const replied = !same(last.author, me)
  return {
    id: thread.id, path: thread.path ?? null, line: thread.line ?? null,
    state: thread.resolved ? 'closed' : replied ? 'author-replied' : 'no-reply',
    authorReply: !thread.resolved && replied ? last.body : null,
  }
}

function seedOf(thread: Thread, me: string): Seed | null {
  if (thread.resolved || thread.path === undefined || thread.line === undefined) return null
  const last = thread.comments.at(-1) as Comment
  const reply = same(last.author, me) ? '' : `\n\n---\n\n**Ответ @${last.author}:**\n\n${last.body}`
  return { filePath: thread.path, lineStart: thread.line, lineEnd: thread.line, side: 'new', source: 'claude-context', text: `${CONTEXT_NOTE_PREFIX}\n\n${thread.comments[0].body}${reply}` }
}

// --checkout: переключить чистое рабочее дерево на head PR, чтобы объяснения вне диффа шли по нужной ветке.
// FETCH_HEAD актуален только когда локальный дифф удался (`checkHead` сверил его с head PR).
function switchToHead(shell: Shell, warnings: string[], headRef: string, headSha: string, diffIsLocal: boolean): HeadInfo {
  const head: HeadInfo = { ref: headRef, sha: headSha, switched: false, branch: null }
  const git = shell.git
  const status = diffIsLocal ? git?.(['status', '--porcelain']) : undefined
  if (!git || status === undefined || status.code !== 0) {
    warnings.push('git недоступен: дерево не переключено на head PR — объяснения вне диффа могут идти по чужой ветке')
    return head
  }
  if (status.stdout.trim() !== '') {
    warnings.push('грязное рабочее дерево: переключение на head PR пропущено — объяснения вне диффа могут идти по чужой ветке')
    return head
  }
  head.branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim() || null
  if (head.branch === headRef && git(['rev-parse', 'HEAD']).stdout.trim() === headSha) return head
  if (git(['checkout', '-B', headRef, 'FETCH_HEAD']).code === 0) {
    head.switched = true
    head.branch = headRef
  } else {
    warnings.push(`не удалось переключиться на ветку head PR "${headRef}" (возможно, она в другом worktree) — объяснения вне диффа могут идти по чужой ветке`)
  }
  return head
}

export async function prepare(provider: ForgeProvider, number: number, shell: Shell, options: PrepareOptions): Promise<PrepareResult> {
  if (!shell.writeFile) throw new Error('запись файла недоступна')
  const settings = settingsFrom(readDevConventions(shell.readFile))
  const [pull, discussion, me] = await Promise.all([provider.getPull(number), provider.listReviewHistory(number), provider.currentUser()])
  const warnings: string[] = []
  const previous = !options.full && discussion.status === 'complete' ? lastSentReview(discussion.reviews, me) : undefined
  if (discussion.status !== 'complete') warnings.push('история неполная: открыт полный диф')
  const mine = discussion.threads.filter(thread => thread.comments.some(comment => same(comment.author, me)))
  const shownThreads = discussion.errors.some(error => error.includes('связь обсуждения неизвестна')) ? discussion.threads : mine
  const history = { ...discussion, threads: shownThreads.map(thread => ({ ...thread, position: !thread.path || !thread.line || !thread.commitSha ? 'unknown' : thread.commitSha === pull.headSha ? 'current' : 'outdated' })), general: discussion.general.filter(comment => same(comment.author, me)), reviews: discussion.reviews.filter(review => same(review.author, me) && review.state !== 'pending') }
  let baseSha = previous?.commitSha ?? null
  let contextReduced = false
  let raw = localDiff(shell, provider.pullRef(number), pull.baseRef, pull.headSha, settings.context)
  const diffIsLocal = raw !== null
  if (raw === null) {
    contextReduced = true
    raw = await provider.getPullDiff(number)
    checkHead(pull.headSha, (await provider.getPull(number)).headSha)
  }
  let selected = raw
  let hiddenByReview: string[] = []
  if (previous && baseSha) {
    if (!diffIsLocal || !knownCommit(shell, baseSha)) {
      warnings.push(`база ${baseSha.slice(0, 7)} прошлого ревью недоступна: открыт полный диф`)
      baseSha = null
    } else {
      const files = baseSha === pull.headSha ? [] : branchFiles(shell.git!, baseSha, pull.headSha)
      if (files === null) {
        warnings.push('список файлов недоступен: открыт полный диф')
        baseSha = null
      } else {
        const paths = new Set([...files, ...mine.flatMap(t => t.path ? [t.path] : [])])
        const selection = selectReviewFiles(raw, paths)
        selected = selection.patch
        hiddenByReview = selection.hidden
        if (!selected) warnings.push('отбор повторного ревью пуст')
      }
    }
  }
  const filtered = filterPatch(selected, settings.rules, options.show)
  const patchPath = `tmp/drafts/pr-${number}.patch`
  const fullPatchPath = `tmp/drafts/pr-${number}-full.patch`
  checkHead(pull.headSha, (await provider.getPull(number)).headSha)
  shell.writeFile(fullPatchPath, raw)
  shell.writeFile(patchPath, filtered.patch)

  const seeds = mine.flatMap(thread => {
    if (thread.commitSha !== pull.headSha) return []
    const seed = seedOf(thread, me)
    return seed !== null && touches(filtered.patch, seed.filePath, seed.lineStart) ? [seed] : []
  })
  const seedsPath = seeds.length > 0 ? `tmp/drafts/pr-${number}-seeds.json` : null
  if (seedsPath !== null) shell.writeFile(seedsPath, JSON.stringify(seeds, null, 2))

  const parts = [`PR #${number}`]
  if (baseSha !== null) parts.push('полный дифф выбранных файлов относительно merge-base')
  if (filtered.hidden.length > 0) parts.push(`скрыто файлов: ${filtered.hidden.length}`)
  const head = options.checkout === true
    ? switchToHead(shell, warnings, pull.headRef, pull.headSha, diffIsLocal)
    : { ref: pull.headRef, sha: pull.headSha, switched: false, branch: null }
  return {
    number, headSha: pull.headSha, head, mode: baseSha === null ? 'full' : 'incremental', baseSha, contextReduced, warnings, patchPath, fullPatchPath, hiddenByReview, history, seedsPath,
    title: parts.join(' · '), hidden: filtered.hidden, hiddenAll: filtered.hiddenAll, threads: mine.map(thread => summaryOf(thread, me)), seeds,
  }
}
