import type { Page } from 'playwright-core'
import { CliError, EXIT, step } from './errors.mts'

export interface IssueRequest { baseUrl: string; key: string; timeoutMs: number }

export interface RestAttachment { id: string; filename: string; mimeType: string; size: number; content: string }

export interface RestSubtask { key: string; fields: { summary: string; status: { name: string }; issuetype: { name: string } } }

export interface RestComment { author?: { displayName: string }; created: string; body: string }

interface RestFields { description?: string | null; attachment?: RestAttachment[]; subtasks?: RestSubtask[]; comment?: { comments: RestComment[]; total: number } }

// REST с куками той же сессии: описание приходит исходной Wiki-разметкой, диалоги интерфейса не нужны.
export function readFields(page: Page, { baseUrl, key, timeoutMs }: IssueRequest, fields: (keyof RestFields)[]): Promise<RestFields> {
  return step('read', 'Чтение', `полей задачи ${key}`, async () => {
    const response = await page.request.get(`${baseUrl}/rest/api/2/issue/${key}?fields=${fields.join(',')}`, { timeout: timeoutMs })
    if (!response.ok()) throw new CliError(`Чтение полей задачи ${key}: HTTP ${response.status()}.`, EXIT.FAILURE, 'read')
    return (await response.json()).fields
  })
}
