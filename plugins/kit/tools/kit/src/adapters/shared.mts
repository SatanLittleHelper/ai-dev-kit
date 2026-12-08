import type { Artifact } from '../adapter.mts'
import { DELIVERY_KINDS } from '../project.mts'
import { isObject, type RegistryEntry } from '../types.mts'

export type AdapterOptions = { kitPath?: string; repo?: string; stackPlugins?: readonly string[] }

export const KIT_PATH = '.claude/ai-dev-kit'
export const REPO = 'SatanLittleHelper/ai-dev-kit'
export const MARKETPLACE = 'ai-dev-kit'

export type Settings = Record<string, any>

export function parseJson(path: string, text: string | undefined): Settings {
  if (!text?.trim()) return {}
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch (error) {
    throw new Error(`${path}: JSON не разбирается (${(error as Error).message})`)
  }
  if (!isObject(doc)) throw new Error(`${path}: корень должен быть объектом`)
  return doc
}

export type Hook = { event: string; command: string; marker: string; matcher?: string; timeout?: number }

// Повторяет rules/hooks/merge-settings.js: хук с тем же маркером в том же событии не добавляется.
export function addHook(settings: Settings, { event, command, marker, matcher, timeout }: Hook): void {
  settings.hooks ||= {}
  settings.hooks[event] ||= []
  const installed = settings.hooks[event].some((entry: any) =>
    Array.isArray(entry?.hooks) && entry.hooks.some((h: any) => typeof h.command === 'string' && h.command.includes(marker)))
  if (installed) return
  settings.hooks[event].push({
    ...(matcher ? { matcher } : {}),
    hooks: [{ type: 'command', command, ...(timeout ? { timeout } : {}) }],
  })
}

// Снятый хук убирается из настроек потребителя, соседние хуки той же записи остаются.
export function removeHook(settings: Settings, event: string, marker: string): void {
  const entries = settings.hooks?.[event]
  const carries = (hook: any) => typeof hook?.command === 'string' && hook.command.includes(marker)
  if (!Array.isArray(entries) || !entries.some((entry: any) => entry?.hooks?.some(carries))) return
  settings.hooks[event] = entries
    .map((entry: any) => entry?.hooks ? { ...entry, hooks: entry.hooks.filter((hook: any) => !carries(hook)) } : entry)
    .filter((entry: any) => !entry?.hooks || entry.hooks.length > 0)
  if (!settings.hooks[event].length) delete settings.hooks[event]
}

export const toJson = (value: unknown): string => JSON.stringify(value, null, 2) + '\n'

export function changed(existing: Readonly<Record<string, string>>, path: string, content: string): Artifact[] {
  return existing[path] === content ? [] : [{ path, content }]
}

// Файл переписывается, только если изменились сами данные: чужое форматирование не повод.
export function edited(existing: Readonly<Record<string, string>>, path: string, doc: Settings, mutate: () => void): Artifact[] {
  const before = JSON.stringify(doc)
  mutate()
  return JSON.stringify(doc) === before ? [] : changed(existing, path, toJson(doc))
}

export function requireKnown(entries: readonly Readonly<RegistryEntry>[], plugins: readonly string[]): void {
  const unknown = plugins.find(name => !entries.some(entry => entry.id === name && DELIVERY_KINDS.includes(entry.kind)))
  if (unknown) throw new Error(`неизвестный плагин «${unknown}»`)
}

// Команды хуков kit-sync, flow-guard и jira-guard. Путь сабмодуля в них зашит так же, как в установщиках.
const SYNC = `${KIT_PATH}/rules/hooks/kit-sync.js`
const GUARD = `${KIT_PATH}/rules/hooks/flow-guard.js`
const JIRA = `${KIT_PATH}/rules/hooks/jira-guard.js`
const MISSING = `{"systemMessage":"ai-dev-kit: submodule ${KIT_PATH} не инициализирован. Выполни: git submodule update --init ${KIT_PATH}"}`

export function sessionHooks(agent: 'claude' | 'codex'): Hook[] {
  const startup = agent === 'codex' ? { matcher: 'startup' } : {}
  const sync = agent === 'claude'
    ? `if [ -f "$CLAUDE_PROJECT_DIR/${SYNC}" ]; then node "$CLAUDE_PROJECT_DIR/${SYNC}" --agent claude; else echo '${MISSING}'; fi`
    : `f="$(git rev-parse --show-toplevel)/${SYNC}"; if [ -f "$f" ]; then node "$f" --agent codex; else echo '${MISSING}'; fi`
  const guard = agent === 'claude'
    ? `if [ -f "$CLAUDE_PROJECT_DIR/${GUARD}" ]; then node "$CLAUDE_PROJECT_DIR/${GUARD}"; fi`
    : `f="$(git rev-parse --show-toplevel)/${GUARD}"; if [ -f "$f" ]; then node "$f"; fi`
  const jira = agent === 'claude'
    ? `if [ -f "$CLAUDE_PROJECT_DIR/${JIRA}" ]; then node "$CLAUDE_PROJECT_DIR/${JIRA}"; fi`
    : `f="$(git rev-parse --show-toplevel)/${JIRA}"; if [ -f "$f" ]; then node "$f"; fi`
  const flow = { command: guard, marker: 'flow-guard.js', timeout: 10 }
  return [
    { event: 'SessionStart', command: sync, marker: 'kit-sync.js', timeout: 10, ...startup },
    { ...flow, event: 'SessionStart', ...startup },
    { ...flow, event: 'Stop' },
    { ...flow, event: 'PreToolUse', matcher: 'Bash' },
    { event: 'PreToolUse', command: jira, marker: 'jira-guard.js', matcher: 'mcp__.*__jira_.*', timeout: 10 },
  ]
}
