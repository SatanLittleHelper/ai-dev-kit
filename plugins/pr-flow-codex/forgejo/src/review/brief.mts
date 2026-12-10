import type { ReviewDraft } from '../../types.mts'

const quote = (text: string): string => text.split('\n').map(line => `> ${line}`).join('\n')

// Детерминированный markdown брифа ревью: вердикт, сводка, каждый комментарий — заголовок с якорем и полный текст цитатой.
export function renderBrief(number: number, draft: ReviewDraft): string {
  const lines = [`# PR #${number} — замечания ревью`, '', `**Вердикт:** ${draft.verdict}`, '']
  if (draft.body.trim() !== '') lines.push(draft.body, '')
  for (const comment of draft.comments) {
    const range = comment.endLine !== undefined && comment.endLine !== comment.line ? `${comment.line}–${comment.endLine}` : String(comment.line)
    lines.push(`## ${comment.path}:${range} (${comment.side ?? 'new'})`, '', quote(comment.body), '')
  }
  return lines.join('\n')
}
