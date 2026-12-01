import { join } from 'node:path'
import { CliError, EXIT, technicalCode } from './errors.mts'

export interface JiraConfig {
  baseUrl: string
  host: string
  ticketPrefix?: string
  defaultIssueType?: string
  dryRun?: boolean
  inProgressTransition?: string
  inProgressStatus?: string
}

const CONFIG_FILE = join('.claude', 'dev-conventions.json')

const flag = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined)
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

export function loadConfig(cwd: string, readFile: (path: string) => string): JiraConfig {
  const path = join(cwd, CONFIG_FILE)
  let raw: string
  try {
    raw = readFile(path)
  } catch (error) {
    throw new CliError(`Не найден ${path}${technicalCode(error) ? ` (${technicalCode(error)})` : ''}: запустите команду из корня проекта.`, EXIT.FAILURE, 'config')
  }
  let json: { ticketPrefix?: unknown; jira?: {
    baseUrl?: unknown
    defaultIssueType?: unknown
    dryRun?: unknown
    inProgressTransition?: unknown
    inProgressStatus?: unknown
  } }
  try {
    json = JSON.parse(raw)
  } catch {
    throw new CliError(`${path} — невалидный JSON.`, EXIT.FAILURE, 'config')
  }
  const baseUrl = text(json?.jira?.baseUrl)
  if (!baseUrl) throw new CliError('Не задан jira.baseUrl в .claude/dev-conventions.json.', EXIT.FAILURE, 'config')
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new CliError(`jira.baseUrl «${baseUrl}» не похож на URL.`, EXIT.FAILURE, 'config')
  }
  const inProgressTransition = text(json.jira?.inProgressTransition)
  const inProgressStatus = text(json.jira?.inProgressStatus)
  return {
    baseUrl: url.origin + url.pathname.replace(/\/+$/, ''),
    host: url.host,
    ticketPrefix: text(json.ticketPrefix),
    defaultIssueType: text(json.jira?.defaultIssueType),
    dryRun: flag(json.jira?.dryRun),
    ...(inProgressTransition ? { inProgressTransition } : {}),
    ...(inProgressStatus ? { inProgressStatus } : {}),
  }
}

export function issueUrl(baseUrl: string, key: string): string {
  return `${baseUrl}/browse/${key}`
}

export function resolveProject(flag: string | undefined, config: JiraConfig): string {
  const project = flag ?? config.ticketPrefix
  if (!project) throw new CliError('Не задан код проекта: укажите --project или ticketPrefix в .claude/dev-conventions.json.', EXIT.FAILURE, 'config')
  return project
}

export function resolveIssueType(flag: string | undefined, config: JiraConfig): string {
  const type = flag ?? config.defaultIssueType
  if (!type) throw new CliError('Не задан тип задачи: укажите --type или jira.defaultIssueType в .claude/dev-conventions.json.', EXIT.FAILURE, 'config')
  return type
}

// Флаг командной строки главнее настройки jira.dryRun; без обоих задача создаётся по-настоящему.
export function resolveDryRun(flagValue: boolean | undefined, config: JiraConfig): boolean {
  return flagValue ?? config.dryRun ?? false
}
