import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { join } from 'node:path'
import { claudeImport, projectClaudeImport, projectClaudeSettings } from '../adapters/claude.mts'
import { appendCodexPlugin, CodexConfigMergeBlocked, codexPluginHeader, codexPluginNames, projectCodexConfig, projectCodexHooks } from '../adapters/codex.mts'
import { parseOpenCodeConfig, projectOpenCodeConfig } from '../adapters/opencode.mts'
import { MARKETPLACE, parseJson, sessionHooks, type Hook } from '../adapters/shared.mts'
import type { Artifact } from '../adapter.mts'
import { overrideOf, projectBasePlugins, projectDependencies } from '../project.mts'
import { parseCodexConfig, selectPlugins, STACK_PLUGINS } from '../update-config.mts'
import type { Runner } from '../update.mts'
import { isObject, type Agent, type RegistryEntry } from '../types.mts'
import { script, writtenFix } from './fix.mts'
import { check, type DoctorCheck } from './report.mts'

type Doc = Record<string, unknown>
export type Context = { root: string; entries: RegistryEntry[]; runner: Runner }
export type WrittenState = {
  checks: DoctorCheck[]
  files: Map<string, { text: string | undefined; doc: Doc }>
  enabled: Map<'claude' | 'codex', string[]>
}

const SETTINGS = '.claude/settings.json'
const CODEX_CONFIG = '.codex/config.toml'
const CODEX_HOOKS = '.codex/hooks.json'
const OPENCODE_CONFIG = 'opencode.jsonc'
const IMPORT_FILE = 'CLAUDE.md'

const object = (value: unknown): Doc => isObject(value) ? value : {}
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const pluginKey = (name: string) => `${name}@${MARKETPLACE}`
const projected = (artifact: Artifact | undefined, current: Doc, parse: (text: string) => Doc): Doc =>
  artifact ? parse(artifact.content) : current

export function hookCommands(doc: Doc, event: string): string[] {
  return array(object(doc.hooks)[event]).flatMap(group =>
    array(object(group).hooks).map(hook => object(hook).command).filter((command): command is string => typeof command === 'string'))
}

function confirmRecord(agent: Agent, path: string, item: string, present: boolean, fix?: string): DoctorCheck {
  return present ? check(agent, 'written', item, 'ok', `${path}: ${item} настроен`)
    : check(agent, 'written', item, 'error', `${path}: требуется настроить ${item}`, fix ?? writtenFix(agent, item))
}

function hookChecks(agent: 'claude' | 'codex', path: string, doc: Doc, next: Doc, hooks: Hook[]): DoctorCheck[] {
  return hooks.map(({ event, marker }) => {
    const has = (config: Doc) => hookCommands(config, event).some(command => command.includes(marker))
    return confirmRecord(agent, path, `hook:${event}:${marker}`, has(doc) && has(next))
  })
}

function stackSelection({ root, entries }: Context, agent: 'claude' | 'codex', states: Doc) {
  const available = Object.keys(STACK_PLUGINS).filter(name =>
    entries.some(entry => entry.id === name && entry.kind === 'external-plugin' && overrideOf(entry, agent) !== false))
  return {
    available,
    selected: selectPlugins(root, available, states),
    disabled: available.filter(name => states[pluginKey(name)] === false),
  }
}

function pluginCheck(
  agent: 'claude' | 'codex', path: string, item: string, state: unknown, fix?: string,
): DoctorCheck {
  if (state === false) return { ...check(agent, 'written', item, 'ok', `${path}: ${item} отключён`), kind: 'disabled' }
  return confirmRecord(agent, path, item, state === true, fix)
}

function checkToggles(states: Doc, keys: string[], field: string): void {
  for (const key of keys) {
    if (Object.hasOwn(states, key) && typeof states[key] !== 'boolean') {
      throw new Error(`${field}.${key}: ожидалось true или false`)
    }
  }
}

// Проверка коммита живёт в ядре pr-flow: выключенный мод выключает и её, молчать об этом нельзя.
function commitGuard(agent: 'claude' | 'codex', path: string, states: Doc): DoctorCheck[] {
  const key = pluginKey('pr-flow')
  return states[key] === false
    ? [check(agent, 'written', 'guard:commit-message', 'warning', `${path}: проверка сообщения коммита не работает, отключён мод pr-flow`, `включите ${key} в ${path}`)]
    : []
}

function claudeSettings(doc: Doc, existing: Record<string, string>, context: Context, state: WrittenState): DoctorCheck[] {
  if (doc.enabledPlugins !== undefined && !isObject(doc.enabledPlugins)) throw new Error('enabledPlugins должен быть объектом')
  const states = object(doc.enabledPlugins)
  const { entries } = context
  const dependencies = projectDependencies(entries).map(({ plugin, marketplace }) => `${plugin}@${marketplace}`)
  const stacks = stackSelection(context, 'claude', states)
  const plugins = [...new Set([...projectBasePlugins(entries), ...stacks.selected, ...stacks.disabled].map(pluginKey))]
  const managed = [...plugins, ...dependencies]
  checkToggles(states, [...managed, ...stacks.available.map(pluginKey)], 'enabledPlugins')
  const [artifact] = projectClaudeSettings(entries, existing, { stackPlugins: stacks.selected })
  const next = projected(artifact, doc, text => parseJson(SETTINGS, text))
  const marketplace = object(doc.extraKnownMarketplaces)[MARKETPLACE]
  const nextMarketplace = object(next.extraKnownMarketplaces)[MARKETPLACE]
  const checks = [
    confirmRecord('claude', SETTINGS, 'marketplace', isObject(marketplace) && isDeepStrictEqual(marketplace, nextMarketplace)),
    ...hookChecks('claude', SETTINGS, doc, next, sessionHooks('claude')),
    ...plugins.map(key => pluginCheck('claude', SETTINGS, `plugin:${key}`, states[key])),
    ...dependencies.map(key => pluginCheck('claude', SETTINGS, `dependency:${key}`, states[key], script('dependencies/install.sh'))),
  ]
  const legacy = pluginKey(MARKETPLACE)
  if (Object.hasOwn(states, legacy) && !Object.hasOwn(object(next.enabledPlugins), legacy)) {
    checks.push(check('claude', 'written', `config:${SETTINGS}:enabledPlugins.${legacy}`, 'error',
      `${SETTINGS}: устаревшая запись enabledPlugins.${legacy}`, `удалите enabledPlugins.${legacy} из ${SETTINGS}`))
  }
  checks.push(...commitGuard('claude', SETTINGS, states))
  state.enabled.set('claude', managed.filter(key => states[key] === true))
  return checks
}

function codexSettings(doc: Doc, existing: Record<string, string>, context: Context, state: WrittenState): DoctorCheck[] {
  const sections = object(doc.plugins)
  const toggles = Object.fromEntries(Object.entries(sections)
    .filter(([, section]) => isObject(section) && Object.hasOwn(section, 'enabled'))
    .map(([key, section]) => [key, object(section).enabled]))
  const stacks = stackSelection(context, 'codex', toggles)
  const names = codexPluginNames(context.entries, [...stacks.selected, ...stacks.disabled])
  const keys = names.map(pluginKey)
  checkToggles(toggles, [...keys, ...stacks.available.map(pluginKey)], 'plugins')
  for (const key of keys) {
    if (Object.hasOwn(sections, key) && !isObject(sections[key])) throw new Error(`plugins.${key}: ожидалась таблица`)
  }

  let next = doc
  let manual = false
  try {
    const [artifact] = projectCodexConfig(context.entries, existing, stacks.selected)
    next = projected(artifact, doc, parseCodexConfig)
  } catch (error) {
    if (!(error instanceof CodexConfigMergeBlocked)) throw error
    manual = true
  }
  const proposed = object(next.plugins)
  const text = existing[CODEX_CONFIG] ?? ''
  const checks = keys.map(key => {
    const item = `plugin:${key}`
    let fix: string | undefined
    if (toggles[key] === undefined
      && (manual || Object.hasOwn(sections, key) || !Object.hasOwn(proposed, key) || !canInstallCodexPlugin(text, key))) {
      fix = `в ${CODEX_CONFIG} задайте enabled = true в plugins."${key}" с учётом текущей формы таблицы`
    }
    return pluginCheck('codex', CODEX_CONFIG, item, toggles[key], fix)
  })
  checks.push(...commitGuard('codex', CODEX_CONFIG, toggles))
  state.enabled.set('codex', keys.filter(key => toggles[key] === true))
  return checks
}

// Установщик распознаёт только буквальный заголовок. Установка kit также добавляет pr-flow.
export function canInstallCodexPlugin(text: string, key: string): boolean {
  const keys = key === pluginKey('kit') ? [key, pluginKey('pr-flow')] : [key]
  const lines = text.split('\n').map(line => line.trim())
  let merged = text
  for (const id of keys) {
    if (!lines.includes(codexPluginHeader(id))) merged = appendCodexPlugin(merged, id)
  }
  try {
    parseCodexConfig(merged)
    return true
  } catch {
    return false
  }
}

export function configuredPaths(doc: Doc, field: 'skills' | 'plugins'): string[] {
  return array(doc[field]).map(item => typeof item === 'string' ? item : object(item).package)
    .filter((path): path is string => typeof path === 'string')
}

function openCodeChecks(doc: Doc, existing: Record<string, string>, context: Context): DoctorCheck[] {
  const [artifact] = projectOpenCodeConfig(context.entries, existing)
  const next = projected(artifact, doc, parseOpenCodeConfig)
  const desired = projected(projectOpenCodeConfig(context.entries, {})[0], {}, parseOpenCodeConfig)
  const checks = Object.keys(object(desired.commands)).map(name =>
    confirmRecord('opencode', OPENCODE_CONFIG, `command:${name}`, Object.hasOwn(object(doc.commands), name),
      Array.isArray(doc.commands) ? `добавьте команду ${name} в объект commands в ${OPENCODE_CONFIG}` : undefined))
  for (const field of ['skills', 'plugins'] as const) {
    const current = configuredPaths(doc, field)
    for (const path of configuredPaths(desired, field)) {
      const item = `${field}:${path}`
      checks.push(field === 'plugins' && !current.includes(path)
        ? check('opencode', 'written', item, 'warning',
            `${OPENCODE_CONFIG}: ${path.endsWith('quick-actions-opencode') ? `не подключены кнопки ${path}` : `не подключён ${path}, его защиты не работают`}`,
            writtenFix('opencode', item))
        : confirmRecord('opencode', OPENCODE_CONFIG, item, current.includes(path)))
    }
  }
  for (const [field, value] of Object.entries(next)) {
    const represented = ['skills', 'plugins', 'commands'].includes(field)
      && (field === 'commands' ? isObject(doc[field]) : Array.isArray(doc[field]))
    if (represented || (doc[field] === undefined && field !== '$schema') || isDeepStrictEqual(doc[field], value)) continue
    const fix = `исправьте поле ${field} в ${OPENCODE_CONFIG}; ожидается ${JSON.stringify(value)}`
    checks.push(check('opencode', 'written', `config:${OPENCODE_CONFIG}:${field}`, 'error',
      `${OPENCODE_CONFIG}: требуется исправить поле ${field}`, fix))
  }
  return checks
}

export function writtenChecks(agents: Agent[], context: Context): WrittenState {
  const state: WrittenState = { checks: [], files: new Map(), enabled: new Map() }
  function inspect(
    agent: Agent, path: string, parse: (text?: string) => Doc,
    evaluate: (doc: Doc, existing: Record<string, string>) => DoctorCheck[],
  ) {
    try {
      let text: string | undefined
      try {
        text = readFileSync(join(context.root, path), 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      const doc = parse(text)
      state.files.set(path, { text, doc })
      state.checks.push(...evaluate(doc, text === undefined ? {} : { [path]: text }))
    } catch (error) {
      state.checks.push({ ...check(agent, 'written', `config:${path}`, 'error',
        `${path}: ${(error as Error).message}`, `исправьте ${path} и повторите диагностику`), kind: 'unreadable' })
    }
  }

  for (const agent of agents) {
    if (agent === 'claude') {
      inspect(agent, SETTINGS, text => parseJson(SETTINGS, text), (doc, existing) => claudeSettings(doc, existing, context, state))
      inspect(agent, IMPORT_FILE, () => ({}), (_doc, existing) => projectClaudeImport(existing).length
        ? [check(agent, 'written', 'import', 'error',
            `${IMPORT_FILE}: добавьте строку ${claudeImport()} вручную или запустите setup.sh, который может обновить сабмодуль`,
            writtenFix(agent, 'import'))]
        : [check(agent, 'written', 'import', 'ok', `${IMPORT_FILE}: импорт кита подключён`)])
    } else if (agent === 'codex') {
      inspect(agent, CODEX_CONFIG, text => parseCodexConfig(text ?? ''), (doc, existing) => codexSettings(doc, existing, context, state))
      inspect(agent, CODEX_HOOKS, text => parseJson(CODEX_HOOKS, text), (doc, existing) => {
        const [artifact] = projectCodexHooks(existing)
        const next = projected(artifact, doc, text => parseJson(CODEX_HOOKS, text))
        return hookChecks(agent, CODEX_HOOKS, doc, next, sessionHooks('codex'))
      })
    } else {
      inspect(agent, OPENCODE_CONFIG, parseOpenCodeConfig, (doc, existing) => openCodeChecks(doc, existing, context))
    }
  }
  return state
}
