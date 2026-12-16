import { createHash } from 'node:crypto'
import { reviewCommentBody } from '../src/review/format.mts'
import type { Reply, ReviewDraft } from '../src/types.mts'

const THREAD_KEY = /^\d+:(.*):(\d+)$/

export type Payload = { action: 'review'; draft: ReviewDraft; headSha?: string } | { action: 'reply'; replies: Reply[] }

// Отпечаток привязан к команде, номеру PR и точному содержимому: --confirm принимает только его.
export function digestOf(number: number, payload: Payload): string {
  return createHash('sha256').update(JSON.stringify({ number, payload })).digest('hex').slice(0, 12)
}

const quote = (text: string): string => text.split('\n').map(line => `> ${line}`).join('\n')

function placeOf(reply: Reply): string {
  if (reply.threadId === undefined) return 'общий комментарий'
  const match = THREAD_KEY.exec(reply.threadId)
  return match ? `${match[1]}:${match[2]}` : reply.threadId
}

// Готовый к показу пользователю текст: что именно и куда будет опубликовано.
export function renderPreview(number: number, payload: Payload): string {
  const blocks: string[] = []
  if (payload.action === 'review') {
    const { draft } = payload
    blocks.push(`Ревью PR #${number} · вердикт: ${draft.verdict}`, `Общий текст:\n${quote(draft.body)}`)
    draft.comments.forEach((comment, index) => {
      const lines = comment.endLine !== undefined && comment.endLine !== comment.line ? `${comment.line}–${comment.endLine}` : `${comment.line}`
      const side = comment.side === 'old' ? ' (старая версия)' : ''
      blocks.push(`Комментарий ${index + 1} · ${comment.path}:${lines}${side}\n${quote(reviewCommentBody(comment))}`)
    })
  } else {
    blocks.push(`Ответы в PR #${number} · всего ${payload.replies.length}`)
    payload.replies.forEach((reply, index) => {
      const cited = reply.quote === undefined ? '' : `\nНа комментарий:\n${quote(reply.quote)}\nОтвет:`
      blocks.push(`Ответ ${index + 1} · ${placeOf(reply)}${cited}\n${quote(reply.body)}`)
    })
  }
  const digest = digestOf(number, payload)
  blocks.push(
    'Ничего не опубликовано. Покажите пользователю этот текст в чате целиком и дождитесь подтверждения.',
    `Публикация: повторите команду с --confirm --digest ${digest}`,
  )
  return blocks.join('\n\n')
}
