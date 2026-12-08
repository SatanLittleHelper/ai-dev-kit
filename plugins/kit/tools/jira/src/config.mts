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
  bugTypes?: string[]
}

const CONFIG_FILE = join('.claude', 'dev-conventions.json')
const LOCAL_FILE = join('.claude', 'dev-conventions.local.json')

const flag = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined)
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

const isObj = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

// Мини-копия deep-merge из tools/sidecar (jira остаётся без кросс-импортов):
// local побеждает по ключам рекурсивно для объектов; массивы/скаляры заменяются целиком.
function deepMerge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(over)) {
    out[key] = isObj(value) && isObj(out[key]) ? deepMerge(out[key] as Record<string, unknown>, value) : value
  }
  return out
}

// Читает и парсит необязательный dev-conventions: нет файла → null, иначе невалидный JSON → ошибка с путём.
function readOptional(readFile: (path: string) => string, path: string): Record<string, unknown> | null {
  let raw: string
  try {
    raw = readFile(path)
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return null
    throw new CliError(`Не найден ${path}${technicalCode(error) ? ` (${technicalCode(error)})` : ''}: запустите команду из корня проекта.`, EXIT.FAILURE, 'config')
  }
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    throw new CliError(`${path} — невалидный JSON.`, EXIT.FAILURE, 'config')
  }
}

// Сырой смерженный dev-conventions (проектный + local, local побеждает) для потребителей, которым нужен весь объект.
// Нет ни одного файла → null (вызывающий решает, ошибка ли это).
export function loadMergedConfig(cwd: string, readFile: (path: string) => string): Record<string, unknown> | null {
  const project = readOptional(readFile, join(cwd, CONFIG_FILE))
  const local = readOptional(readFile, join(cwd, LOCAL_FILE))
  if (project === null && local === null) return null
  return deepMerge(project ?? {}, local ?? {})
}

export function loadConfig(cwd: string, readFile: (path: string) => string): JiraConfig {
  const json = loadMergedConfig(cwd, readFile) as { ticketPrefix?: unknown; jira?: {
    baseUrl?: unknown
    defaultIssueType?: unknown
    dryRun?: unknown
    inProgressTransition?: unknown
    inProgressStatus?: unknown
    bugTypes?: unknown
  } } | null
  if (json === null) {
    throw new CliError(`Не найден ${join(cwd, CONFIG_FILE)}: запустите команду из корня проекта.`, EXIT.FAILURE, 'config')
  }
  const baseUrl = text(json.jira?.baseUrl)
  if (!baseUrl) throw new CliError('Не задан jira.baseUrl в .claude/dev-conventions.json (или .local).', EXIT.FAILURE, 'config')
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new CliError(`jira.baseUrl «${baseUrl}» не похож на URL.`, EXIT.FAILURE, 'config')
  }
  const inProgressTransition = text(json.jira?.inProgressTransition)
  const inProgressStatus = text(json.jira?.inProgressStatus)
  const bugTypes = Array.isArray(json.jira?.bugTypes) ? json.jira.bugTypes.flatMap(value => text(value) ?? []) : []
  return {
    baseUrl: url.origin + url.pathname.replace(/\/+$/, ''),
    host: url.host,
    ticketPrefix: text(json.ticketPrefix),
    defaultIssueType: text(json.jira?.defaultIssueType),
    dryRun: flag(json.jira?.dryRun),
    ...(inProgressTransition ? { inProgressTransition } : {}),
    ...(inProgressStatus ? { inProgressStatus } : {}),
    ...(bugTypes.length ? { bugTypes } : {}),
  }
}

export function issueUrl(baseUrl: string, key: string): string {
  return `${baseUrl}/browse/${key}`
}

export function resolveProject(flag: string | undefined, config: JiraConfig): string {
  const project = flag ?? config.ticketPrefix
  if (!project) throw new CliError('Не задан код проекта: укажите --project или ticketPrefix в .claude/dev-conventions.json (или .local).', EXIT.FAILURE, 'config')
  return project
}

export function resolveIssueType(flag: string | undefined, config: JiraConfig): string {
  const type = flag ?? config.defaultIssueType
  if (!type) throw new CliError('Не задан тип задачи: укажите --type или jira.defaultIssueType в .claude/dev-conventions.json (или .local).', EXIT.FAILURE, 'config')
  return type
}

// Флаг командной строки главнее настройки jira.dryRun; без обоих задача создаётся по-настоящему.
export function resolveDryRun(flagValue: boolean | undefined, config: JiraConfig): boolean {
  return flagValue ?? config.dryRun ?? false
}
