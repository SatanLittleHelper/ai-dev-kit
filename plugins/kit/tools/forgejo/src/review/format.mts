import type { ReviewDraft } from '../types.mts'

export function reviewCommentBody(comment: ReviewDraft['comments'][number]): string {
  const { line, endLine, body } = comment
  return endLine === undefined || endLine === line ? body : `строки ${line}–${endLine}\n\n${body}`
}
