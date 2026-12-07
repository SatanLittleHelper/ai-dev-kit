import type { Adapter } from '../adapter.mts'
import type { RegistryEntry } from '../types.mts'
import { projectBasePlugins } from '../project.mts'
import {
  addHook, edited, KIT_PATH, MARKETPLACE, parseJson, REPO, requireKnown, sessionHooks, type AdapterOptions, type Settings,
} from './shared.mts'

const SETTINGS = '.claude/settings.json'

// Повторяет mods/merge-plugin-settings.js с флагом --auto-update.
function enablePlugins(settings: Settings, repo: string, plugins: readonly string[]): void {
  settings.extraKnownMarketplaces ||= {}
  const known = settings.extraKnownMarketplaces[MARKETPLACE]
  if (!known) settings.extraKnownMarketplaces[MARKETPLACE] = { source: { source: 'github', repo }, autoUpdate: true }
  else if (!('autoUpdate' in known)) known.autoUpdate = true
  settings.enabledPlugins ||= {}
  delete settings.enabledPlugins[`${MARKETPLACE}@${MARKETPLACE}`]
  for (const plugin of plugins) {
    const key = `${plugin}@${MARKETPLACE}`
    if (!(key in settings.enabledPlugins)) settings.enabledPlugins[key] = true
  }
}

export function claudeHooks(kitPath = KIT_PATH) {
  return [{
    event: 'PreToolUse',
    matcher: 'Bash',
    marker: 'enforce-commit-rules.js',
    command: `node "$CLAUDE_PROJECT_DIR/${kitPath}/rules/hooks/enforce-commit-rules.js"`,
  }, ...sessionHooks('claude')]
}

export const claudeImport = (kitPath = KIT_PATH): string => `@${kitPath}/rules/RULES.md`

export function projectClaudeSettings(
  entries: readonly RegistryEntry[],
  existing: Readonly<Record<string, string>>,
  { kitPath = KIT_PATH, repo = REPO, stackPlugins = [] }: AdapterOptions = {},
) {
  requireKnown(entries, stackPlugins)
  const settings = parseJson(SETTINGS, existing[SETTINGS])
  return edited(existing, SETTINGS, settings, () => {
    for (const hook of claudeHooks(kitPath)) addHook(settings, hook)
    enablePlugins(settings, repo, [...projectBasePlugins(entries), ...stackPlugins])
  })
}

export function projectClaudeImport(existing: Readonly<Record<string, string>>, kitPath = KIT_PATH) {
  const importLine = claudeImport(kitPath)
  const path = 'CLAUDE.md'
  const current = existing[path] ?? ''
  return current.split('\n').some(line => line.trim() === importLine)
    ? []
    : [{ path, content: `${current}\n${importLine}\n` }]
}

export function createClaudeAdapter(options: AdapterOptions = {}): Adapter {
  return {
    id: 'claude',
    project(entries, existing) {
      return [
        ...projectClaudeSettings(entries, existing, options),
        ...projectClaudeImport(existing, options.kitPath),
      ]
    },
  }
}
