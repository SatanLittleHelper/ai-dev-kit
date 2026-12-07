import type { Adapter } from '../adapter.mts'
import { projectCodexMarketplace } from '../project.mts'
import { isObject, type RegistryEntry } from '../types.mts'
import { parseCodexConfig } from '../update-config.mts'
import { agentsMd } from './agents-md.mts'
import { addHook, changed, edited, KIT_PATH, MARKETPLACE, parseJson, requireKnown, sessionHooks, type AdapterOptions } from './shared.mts'

const CONFIG = '.codex/config.toml'
const HOOKS = '.codex/hooks.json'

export class CodexConfigMergeBlocked extends Error {}

export function codexPluginNames(entries: readonly RegistryEntry[], stackPlugins: readonly string[] = []): string[] {
  requireKnown(entries, stackPlugins)
  const names = (kind: RegistryEntry['kind']) =>
    projectCodexMarketplace(entries.filter(entry => entry.kind === kind)).map(({ name }) => name)
  const available = new Set(projectCodexMarketplace([...entries]).map(({ name }) => name))
  return [...new Set([...names('skill-plugin'), ...stackPlugins.filter(name => available.has(name)), ...names('mod')])]
}

export const codexPluginHeader = (key: string) => `[plugins."${key}"]`

export function appendCodexPlugin(text: string, key: string): string {
  const separator = !text || text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n'
  return `${text}${separator}${codexPluginHeader(key)}\nenabled = true\n`
}

export function editCodexConfig(current: string, plugins: readonly string[]): string {
  let text = current
  let config: Record<string, unknown>
  try {
    config = parseCodexConfig(current)
  } catch (error) {
    throw new Error(`${CONFIG}: ${(error as Error).message}`)
  }
  const existing = isObject(config.plugins) ? config.plugins : {}
  for (const name of plugins) {
    const key = `${name}@${MARKETPLACE}`
    if (Object.hasOwn(existing, key)) continue
    text = appendCodexPlugin(text, key)
  }
  if (text !== current) {
    try {
      parseCodexConfig(text)
    } catch (error) {
      throw new CodexConfigMergeBlocked(`${CONFIG}: секции плагинов нужно добавить вручную (${(error as Error).message})`)
    }
  }
  return text
}

export function projectCodexConfig(
  entries: readonly RegistryEntry[], existing: Readonly<Record<string, string>>, stackPlugins: readonly string[] = [],
) {
  return changed(existing, CONFIG, editCodexConfig(existing[CONFIG] ?? '', codexPluginNames(entries, stackPlugins)))
}

export function projectCodexHooks(existing: Readonly<Record<string, string>>) {
  const hooks = parseJson(HOOKS, existing[HOOKS])
  return edited(existing, HOOKS, hooks, () => {
    for (const hook of sessionHooks('codex')) addHook(hooks, hook)
  })
}

export function createCodexAdapter({ kitPath = KIT_PATH, stackPlugins = [] }: AdapterOptions = {}): Adapter {
  return {
    id: 'codex',
    project(entries, existing) {
      return [
        ...projectCodexConfig(entries, existing, stackPlugins),
        ...projectCodexHooks(existing),
        ...agentsMd(entries, existing, kitPath),
      ]
    },
  }
}
