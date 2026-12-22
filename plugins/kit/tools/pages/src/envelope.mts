import { CliError } from './errors.mts'

export interface NeedsInput {
  result: 'needs-input'
  question: string
  options?: unknown[]
}

export const needsInput = (question: string, options?: unknown[]): NeedsInput => ({ result: 'needs-input', question, ...(options ? { options } : {}) })

// Общие тексты needs-input: вопрос про токен — дословно тот, что был в fetch.mts.
export const TOKEN_QUESTION = 'Задайте CONFLUENCE_PERSONAL_TOKEN в окружении терминала (для Confluence Cloud ещё CONFLUENCE_EMAIL); токен не передаётся аргументом.'

export const BASE_URL_QUESTION = 'Задайте pages.confluence.baseUrl в .claude/dev-conventions.json (или .local) и CONFLUENCE_PERSONAL_TOKEN в окружении терминала'

export function json(text: string): Record<string, any> {
  try {
    return JSON.parse(text) as Record<string, any>
  } catch {
    throw new CliError('Confluence вернул не JSON: проверьте pages.confluence.baseUrl', 'network')
  }
}
