import type { Adapter } from '../adapter.mts'
import type { RegistryEntry } from '../types.mts'
import { agentsMd } from './agents-md.mts'
import { addHook, changed, edited, KIT_PATH, MARKETPLACE, parseJson, requireKnown, sessionHooks, type AdapterOptions } from './shared.mts'

const CONFIG = '.codex/config.toml'
const HOOKS = '.codex/hooks.json'

// Повторяет mods/merge-codex-config.js: существующая секция не меняется, даже отключённая.
function enablePlugins(current: string, plugins: readonly string[]): string {
  let text = current
  for (const plugin of plugins) {
    const header = `[plugins."${plugin}@${MARKETPLACE}"]`
    if (text.split('\n').some(line => line.trim() === header)) continue
    if (text) text = `${text.trimEnd()}\n\n`
    text += `${header}\nenabled = true\n`
  }
  return text
}

export function createCodexAdapter({ kitPath = KIT_PATH, stackPlugins = [] }: AdapterOptions = {}): Adapter {
  return {
    id: 'codex',
    project(entries, existing) {
      requireKnown(entries, stackPlugins)
      const ofKind = (kind: RegistryEntry['kind']) => entries.filter(entry => entry.kind === kind).map(entry => entry.id)
      const plugins = [...ofKind('skill-plugin'), ...stackPlugins, ...ofKind('mod')]
      const hooks = parseJson(HOOKS, existing[HOOKS])
      return [
        ...changed(existing, CONFIG, enablePlugins(existing[CONFIG] ?? '', plugins)),
        ...edited(existing, HOOKS, hooks, () => {
          for (const hook of sessionHooks('codex')) addHook(hooks, hook)
        }),
        ...agentsMd(entries, existing, kitPath),
      ]
    },
  }
}
