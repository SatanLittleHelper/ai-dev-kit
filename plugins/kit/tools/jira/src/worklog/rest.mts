import type { Page } from 'playwright-core'
import { CliError, EXIT, step } from '../errors.mts'
import type { IssueRequest } from '../issue-rest.mts'
import type { Entry } from './entries.mts'

const ERROR_BODY_LIMIT = 300

const url = ({ baseUrl, key }: IssueRequest): string => `${baseUrl}/rest/api/2/issue/${key}/worklog`

export function readWorklogComments(page: Page, request: IssueRequest): Promise<string[]> {
  return step('read', 'Чтение', `worklog задачи ${request.key}`, async () => {
    const response = await page.request.get(url(request), { timeout: request.timeoutMs })
    if (!response.ok()) throw new CliError(`Чтение worklog задачи ${request.key}: HTTP ${response.status()}.`, EXIT.FAILURE, 'read')
    const body = await response.json() as { worklogs: { comment?: string }[]; total: number }
    // Неполный список означал бы дубли записей.
    if (body.total > body.worklogs.length) throw new CliError(`Jira отдала не весь worklog задачи ${request.key}.`, EXIT.FAILURE, 'read')
    return body.worklogs.map(item => item.comment ?? '')
  })
}

export function addWorklog(page: Page, request: IssueRequest, entry: Entry): Promise<void> {
  return step('write', 'Запись', `worklog задачи ${request.key}`, async () => {
    const response = await page.request.post(url(request), {
      timeout: request.timeoutMs,
      // Без Origin Jira считает запрос из браузерной сессии межсайтовым и отвечает «XSRF check failed».
      headers: { 'X-Atlassian-Token': 'no-check', Origin: new URL(request.baseUrl).origin },
      data: { comment: entry.comment, started: entry.started, timeSpentSeconds: entry.minutes * 60 },
    })
    if (!response.ok()) {
      const reason = (await response.text()).trim().slice(0, ERROR_BODY_LIMIT)
      throw new CliError(`Запись worklog задачи ${request.key}: HTTP ${response.status()}. ${reason}`, EXIT.FAILURE, 'write')
    }
  })
}
