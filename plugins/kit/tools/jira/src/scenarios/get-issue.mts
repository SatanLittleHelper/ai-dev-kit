import type { Page } from 'playwright-core'
import { downloadAttachments } from '../attachments.mts'
import type { Attachment } from '../attachments.mts'
import { issueUrl } from '../config.mts'
import type { JiraConfig } from '../config.mts'
import { editSel, transitionSel as sel } from '../selectors.mts'
import { readDetails } from '../issue-details.mts'
import type { IssueDetails } from '../issue-details.mts'
import { readFields } from '../issue-rest.mts'
import { readIssue } from './transition-issue.mts'

const UNASSIGNED = ['unassigned', 'не назначен', 'не назначена', 'неназначен', 'неназначена']

interface GetRequest {
  key: string
  config: JiraConfig
  timeoutMs: number
  withDescription?: boolean
  withSubtasks?: boolean
  withComments?: boolean
  // Папка проекта, в tmp/jira которой сохраняются картинки; без неё вложения не запрашиваются.
  attachmentsCwd?: string
}

interface GetResult extends IssueDetails {
  key: string
  url: string
  title: string
  description?: string
  attachments?: Attachment[]
  subtasks?: { key: string; title: string; issueStatus: string; issueType: string }[]
  comments?: { author: string | null; created: string; body: string }[]
  // Jira отдала не все комментарии: отсутствие записи в списке ничего не доказывает.
  commentsTruncated?: true
  issueStatus: string
  assignee: string | null
}

// Только читает карточку: статус и отображаемое имя исполнителя (email Jira на карточке не показывает).
export async function getIssue(page: Page, request: GetRequest): Promise<GetResult> {
  const { key, config, timeoutMs } = request
  const url = issueUrl(config.baseUrl, key)
  page.setDefaultTimeout(timeoutMs)
  page.setDefaultNavigationTimeout(timeoutMs)

  const { status } = await readIssue(page, url, key)
  const raw = (await sel.assigneeValue(page).first().innerText().catch(() => '')).trim().replace(/\s+/g, ' ')
  const assignee = raw && !UNASSIGNED.includes(raw.toLowerCase()) ? raw : null
  const title = (await editSel.title(page).innerText().catch(() => '')).trim()
  const result: GetResult = { key, url, title, issueStatus: status, assignee, ...await readDetails(page, config.bugTypes) }
  const { withDescription, withSubtasks, withComments, attachmentsCwd } = request
  if (withDescription || withSubtasks || withComments || attachmentsCwd) {
    const rest = { baseUrl: config.baseUrl, key, timeoutMs }
    const fields = await readFields(page, rest, [...(withDescription ? ['description' as const] : []), ...(attachmentsCwd ? ['attachment' as const] : []), ...(withSubtasks ? ['subtasks' as const] : []), ...(withComments ? ['comment' as const] : [])])
    if (withDescription) result.description = (fields.description ?? '').replace(/\r\n/g, '\n')
    if (withComments) {
      const { comments, total } = fields.comment ?? { comments: [], total: 0 }
      result.comments = comments.map(({ author, created, body }) => ({ author: author?.displayName ?? null, created, body: body.replace(/\r\n/g, '\n') }))
      if (total > comments.length) result.commentsTruncated = true
    }
    if (withSubtasks) {
      result.subtasks = (fields.subtasks ?? []).map(({ key, fields: child }) => ({
        key, title: child.summary, issueStatus: child.status.name, issueType: child.issuetype.name,
      }))
    }
    if (attachmentsCwd) result.attachments = await downloadAttachments(page, fields.attachment ?? [], { ...rest, cwd: attachmentsCwd })
  }
  return result
}
