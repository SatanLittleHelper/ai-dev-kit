import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from './vendor/smol-toml/dist/index.js'
import { AGENTS, isObject, type Agent } from './types.mts'

export const SUBMODULE = '.claude/ai-dev-kit'
export const MARKETPLACE = 'ai-dev-kit'

export const PROJECT_FILE = '.claude/dev-conventions.json'
export const LOCAL_FILE = '.claude/dev-conventions.local.json'

export class UpdateBlocked extends Error {}

// Исходный репозиторий кита держит маркетплейс-манифест со своим именем в корне проекта;
// у потребителей он лежит внутри submodule, поэтому в корне проекта не встречается.
export function isKitSourceRepo(root: string): boolean {
  const text = readText(root, '.claude-plugin/marketplace.json')
  if (!text.trim()) return false
  try {
    const value: unknown = JSON.parse(text)
    return isObject(value) && value.name === MARKETPLACE
  } catch {
    return false
  }
}

// Отсутствие `.claude/ai-dev-kit` с реестром бывает трёх видов, и лечатся они по-разному:
// объявленный, но не инициализированный submodule (типично для git worktree), исходный
// репозиторий кита (его обновляют git pull, а не kit update) и проект, куда кит не подключали.
// indexStage — stdout `git ls-files --stage -- <submodule>`.
export function kitMissingDiagnosis(root: string, indexStage: string): { reason: string; fix: string } {
  const kit = join(root, SUBMODULE)
  if (indexStage.startsWith('160000 ') && !existsSync(join(kit, '.git'))) {
    return { reason: `submodule ${SUBMODULE} не инициализирован`, fix: `git submodule update --init ${SUBMODULE}` }
  }
  if (isKitSourceRepo(root)) {
    return { reason: 'это исходный репозиторий ai-dev-kit: кит здесь не обновляют — он и есть кит', fix: 'git pull' }
  }
  if (existsSync(kit)) {
    return { reason: `нет ${SUBMODULE}/registry/components.json — submodule на ранней версии кита`, fix: `git submodule update --init --remote ${SUBMODULE}` }
  }
  return { reason: `проект не использует ai-dev-kit: нет ${SUBMODULE}`, fix: 'bash setup.sh — быстрый старт из README' }
}

export function readText(root: string, path: string): string {
  const file = join(root, path)
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

export function readObject(root: string, path: string): Record<string, unknown> {
  const text = readText(root, path)
  if (!text.trim()) return {}
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new UpdateBlocked(`${path} не разбирается как JSON: ${(error as Error).message}`)
  }
  if (!isObject(value)) throw new UpdateBlocked(`${path} должен содержать JSON-объект`)
  return value
}

function parseAgents(value: unknown, source: string): Agent[] {
  const list: unknown[] = Array.isArray(value) ? value : []
  const unknown = list.filter(item => !AGENTS.includes(item as Agent))
  if (!list.length || unknown.length) {
    const problem = unknown.length ? `неизвестный агент ${unknown.join(', ')}` : 'пустой список агентов'
    throw new UpdateBlocked(`${source}: ${problem}; допустимы ${AGENTS.join(', ')}`)
  }
  return AGENTS.filter(agent => list.includes(agent))
}

export function parseAgentList(text: string, source: string): Agent[] {
  return parseAgents(text.split(',').map(item => item.trim()).filter(Boolean), source)
}

export function resolveAgents(root: string, argument?: string): Agent[] | null {
  if (argument !== undefined) return parseAgentList(argument, '--agents')
  const project = readObject(root, PROJECT_FILE)
  const local = readObject(root, LOCAL_FILE)
  for (const [path, config] of [[LOCAL_FILE, local], [PROJECT_FILE, project]] as const) {
    const value = isObject(config.kit) ? config.kit.agents : undefined
    if (value !== undefined) return parseAgents(value, `${path}: kit.agents`)
  }
  return null
}

export function validateAgentConfig(root: string): void {
  readObject(root, PROJECT_FILE)
  readObject(root, LOCAL_FILE)
}

// Файловый детект — политика читающих команд (status/doctor), а не install.
export function detectAgents(root: string): Agent[] {
  return [
    'claude',
    ...(existsSync(join(root, '.codex')) ? ['codex' as const] : []),
    ...(existsSync(join(root, 'opencode.jsonc')) ? ['opencode' as const] : []),
  ]
}

export type AgentChoice = { tty: boolean; prompt: (agents: Agent[]) => Agent[] }

// install: аргумент → kit.agents → вопрос только при терминале; файловый детект не применяется.
export function selectAgentsForInstall(root: string, argument: string | undefined, ctx: AgentChoice): Agent[] | 'needs-input' {
  const resolved = resolveAgents(root, argument)
  if (resolved) return resolved
  return ctx.tty ? ctx.prompt([...AGENTS]) : 'needs-input'
}

export function writeProject(root: string, config: Record<string, unknown>): void {
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, PROJECT_FILE), `${JSON.stringify(config, null, 2)}\n`)
}

export function saveAgents(root: string, agents: Agent[]): void {
  const config = readObject(root, PROJECT_FILE)
  config.kit = { ...(isObject(config.kit) ? config.kit : {}), agents }
  writeProject(root, config)
}

export function marketplaceNames(root: string): string[] {
  const plugins = readObject(root, `${SUBMODULE}/.claude-plugin/marketplace.json`).plugins
  if (!Array.isArray(plugins)) throw new Error('в marketplace.json кита нет списка plugins')
  return plugins.map(plugin => String((plugin as { name: unknown }).name))
}

export const STACK_PLUGINS: Record<string, string> = {
  'angular-best-practices': '@angular/core',
  'nestjs-best-practices': '@nestjs/core',
}

export function claudePlugins(root: string): Record<string, unknown> {
  const enabled = readObject(root, '.claude/settings.json').enabledPlugins
  return isObject(enabled) ? enabled : {}
}

export function parseCodexConfig(text: string): Record<string, unknown> {
  const config = parse(text)
  if (config.plugins !== undefined && !isObject(config.plugins)) {
    throw new Error('plugins должен быть таблицей TOML')
  }
  return config
}

export function codexPlugins(root: string): Record<string, boolean> {
  const plugins = parseCodexConfig(readText(root, '.codex/config.toml')).plugins
  const result: Record<string, boolean> = {}
  if (isObject(plugins)) {
    for (const [key, value] of Object.entries(plugins)) result[key] = !(value === false || (isObject(value) && value.enabled === false))
  }
  return result
}

export function channelStates(root: string, agents: Agent[]): Partial<Record<'claude' | 'codex', Record<string, unknown>>> {
  const states: Partial<Record<'claude' | 'codex', Record<string, unknown>>> = {}
  for (const [agent, read] of [['claude', claudePlugins], ['codex', codexPlugins]] as const) {
    if (!agents.includes(agent)) continue
    try { states[agent] = read(root) } catch { /* ошибку сообщает шаг выбранного канала */ }
  }
  return states
}

export function channelPluginIds(root: string, agents: Agent[]): string[] {
  return [...new Set(Object.values(channelStates(root, agents)).flatMap(Object.keys))]
}

export function selectPlugins(root: string, names: string[], states: Record<string, unknown>): string[] {
  const manifest = readText(root, 'package.json')
  return names.filter(name => {
    const state = states[`${name}@${MARKETPLACE}`]
    if (state === false) return false
    const dependency = STACK_PLUGINS[name]
    return !dependency || state === true || manifest.includes(`"${dependency}"`)
  })
}

export function usesPrettier(root: string): boolean {
  return readdirSync(root).some(name => /^(\.prettierrc|prettier\.config\.)/.test(name))
    || readText(root, 'package.json').includes('"prettier"')
}
