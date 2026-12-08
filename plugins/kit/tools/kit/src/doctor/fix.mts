import { SUBMODULE } from '../update-config.mts'
import type { Agent } from '../types.mts'

export const script = (path: string, ...args: string[]): string => ['bash', `${SUBMODULE}/${path}`, ...args].join(' ')

const HOOK_INSTALLERS: Record<string, string> = {
  'enforce-commit-rules.js': 'rules/hooks/install-hook.sh',
  'kit-sync.js': 'rules/hooks/install-kit-sync.sh',
  'flow-guard.js': 'rules/hooks/install-flow-guard.sh',
  'jira-guard.js': 'rules/hooks/install-flow-guard.sh',
}

export function writtenFix(agent: Agent, item: string): string {
  if (agent === 'opencode') return script('mods/install-opencode.sh')
  if (item === 'import') return script('setup.sh')
  if (item === 'marketplace') return script('mods/install-mods.sh', 'kit')
  if (item.startsWith('hook:')) {
    // Все маркеры приходят из claudeHooks/sessionHooks (те же ключи таблицы); фолбэк — на случай будущего хука.
    return script(HOOK_INSTALLERS[item.split(':')[2]] ?? 'setup.sh', ...(agent === 'codex' ? ['--codex'] : []))
  }
  const name = item.slice(item.indexOf(':') + 1).split('@')[0]
  return script(agent === 'codex' ? 'mods/install-codex-plugins.sh' : 'mods/install-mods.sh', name)
}
