import type { Adapter } from '../adapter.mts'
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

export function createClaudeAdapter({ kitPath = KIT_PATH, repo = REPO, stackPlugins = [] }: AdapterOptions = {}): Adapter {
  return {
    id: 'claude',
    project(entries, existing) {
      requireKnown(entries, stackPlugins)
      const settings = parseJson(SETTINGS, existing[SETTINGS])
      const commitRules = {
        event: 'PreToolUse',
        matcher: 'Bash',
        marker: 'enforce-commit-rules.js',
        command: `node "$CLAUDE_PROJECT_DIR/${kitPath}/rules/hooks/enforce-commit-rules.js"`,
      }
      const importLine = `@${kitPath}/rules/RULES.md`
      const claudeMd = existing['CLAUDE.md'] ?? ''
      return [
        ...edited(existing, SETTINGS, settings, () => {
          for (const hook of [commitRules, ...sessionHooks('claude')]) addHook(settings, hook)
          enablePlugins(settings, repo, [...projectBasePlugins(entries), ...stackPlugins])
        }),
        ...(claudeMd.includes(importLine) ? [] : [{ path: 'CLAUDE.md', content: `${claudeMd}\n${importLine}\n` }]),
      ]
    },
  }
}
