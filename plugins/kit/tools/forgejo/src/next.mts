import type { PrData, Route } from './status.mts'
import { live } from './status.mts'
import type { Comment, Review, Thread } from './types.mts'

// «Что дальше» после работы над PR и обзор чужого PR: всё, что выбирается по состоянию, считает код; агент только пересказывает и спрашивает.

export interface LocalState { dirty: boolean | null; unpushed: number | null }
export interface OpenDialog { place: string; author: string }

export type Advice = 'copy-link' | 'continue-review' | 'close-dialogs' | 'offer-merge' | 'blocked' | 'status'

export interface NextResult {
  number: number
  status: Route['status']
  action: Route['action']
  advice: Advice
  local: LocalState
  unresolved: OpenDialog[]
  say: string[]
  link: string | null
}

const OVERVIEW_FILES_LIMIT = 20
const MARK = '·'

export const linkOf = (number: number, title: string, url: string): string => `[#${number} ${title}](${url})`

export function openDialogs(threads: Thread[]): OpenDialog[] {
  return threads.filter(thread => !thread.resolved && thread.comments.length > 0).map(thread => {
    const first = thread.comments[0]
    return { place: first.path ? `${first.path}:${first.line ?? '?'}` : 'общий', author: thread.comments[thread.comments.length - 1].author }
  })
}

export function nextOf(route: Route, title: string, threads: Thread[], local: LocalState): NextResult {
  const unresolved = openDialogs(threads)
  const link = linkOf(route.number, title, route.url)
  const say: string[] = []
  const isOpenStatus = route.status !== 'влит' && route.status !== 'закрыт'
  const waitingReview = route.isOwn && route.status === 'ждём ревью'

  if (isOpenStatus && unresolved.length > 0) {
    say.push(`Для дальнейшей работы нужно закрыть все диалоги вручную (в Forgejo нельзя сделать это через API): ${unresolved.length} шт.`)
    say.push(...unresolved.map(dialog => `${dialog.place} — @${dialog.author}`))
  }

  let advice: Advice = 'status'
  if (route.status === 'закройте диалоги') advice = 'close-dialogs'
  else if (waitingReview) advice = 'copy-link'
  else if (route.status === 'есть замечания' || route.status === 'конфликт' || route.status === 'упал CI') advice = 'continue-review'
  else if (route.action === 'merge') advice = unresolved.length > 0 ? 'close-dialogs' : 'offer-merge'
  else if (route.action === 'merge-blocked') {
    advice = 'blocked'
    say.push(`Сначала нужно влить #${route.stackParent}`)
  }

  if (waitingReview && ((local.dirty ?? false) || (local.unpushed ?? 0) > 0)) say.unshift('Ревьюеры пока не видят правки: они не запушены')
  const showLink = waitingReview || (unresolved.length > 0 && isOpenStatus)
  return { number: route.number, status: route.status, action: route.action, advice, local, unresolved, say, link: showLink ? link : null }
}

const CI_MARK: Record<string, string> = { success: '✅ success', failure: '❌ failure', pending: '⏳ pending', none: '— none' }
const REVIEW_MARK: Record<Review['state'], string> = { approved: 'approved ✅', changes: 'changes 🔴', comment: 'comment 💬', pending: 'pending ⏳' }

const firstLine = (text: string): string => text.trim().split('\n')[0] ?? ''

export function renderOverview(data: PrData, files: string[], reviews: Review[], discussion: { threads: Thread[]; general: Comment[] }, copyLink: boolean): string {
  const { pull } = data
  const state = `${pull.merged ? 'влит' : pull.state === 'closed' ? 'закрыт' : 'открыт'}${pull.conflicted ? ' · конфликт' : ''}`
  const failed = data.ci.failed.length > 0 ? ` (${data.ci.failed.join(', ')})` : ''
  const out: string[] = [
    `${linkOf(pull.number, pull.title, pull.url)} ${MARK} ${pull.author} ${MARK} ${pull.headRef} → ${pull.baseRef}`,
    `**Состояние:** ${state} ${MARK} CI ${CI_MARK[data.ci.state] ?? data.ci.state}${failed}`,
    `**Описание:** ${pull.body?.trim() ? pull.body.trim() : 'Описания нет'}`,
  ]
  if (files.length > 0) {
    const shown = files.slice(0, OVERVIEW_FILES_LIMIT)
    const rest = files.length - shown.length
    out.push(`**Файлы (${files.length}):**\n${shown.map(file => `- ${file}`).join('\n')}${rest > 0 ? `\n- и ещё ${rest}` : ''}`)
  }
  const reviewLines = live({ ...data, reviews, threads: [] }).reviews.filter(review => !review.dismissed).map(review => `- ${review.author} — ${REVIEW_MARK[review.state]}${review.body.trim() ? `: ${firstLine(review.body)}` : ''}`)
  if (reviewLines.length > 0) out.push(`**Ревью:**\n${reviewLines.join('\n')}`)
  const threads = live({ ...data, threads: discussion.threads }).threads
  const open = threads.filter(thread => !thread.resolved)
  const resolved = threads.length - open.length
  const discussionLines = [
    ...open.map(thread => `- ${thread.comments[0].path ?? 'общий'}${thread.comments[0].line ? `:${thread.comments[0].line}` : ''} — ${thread.comments[thread.comments.length - 1].author}: ${firstLine(thread.comments[thread.comments.length - 1].body)}`),
    ...(resolved > 0 ? [`Закрытых диалогов: ${resolved}`] : []),
    ...discussion.general.map(comment => `- общий — ${comment.author}: ${firstLine(comment.body)}`),
  ]
  if (discussionLines.length > 0) out.push(`**Обсуждение:**\n${discussionLines.join('\n')}`)
  if (copyLink) out.push(linkOf(pull.number, pull.title, pull.url))
  return `${out.join('\n\n')}\n`
}
