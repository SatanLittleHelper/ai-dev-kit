import { SUBMODULE } from '../update-config.mts'
import type { Agent } from '../types.mts'

export const script = (path: string, ...args: string[]): string => ['bash', `${SUBMODULE}/${path}`, ...args].join(' ')

export const installCmd = (agent: Agent): string => ['node', `${SUBMODULE}/plugins/kit/tools/kit/cli/main.mts`, 'install', '--agents', agent].join(' ')

export function writtenFix(agent: Agent, item: string): string {
  // C2: чинимые установкой проверки (плагины/маркетплейс/хуки/opencode-wiring) → целевой путь kit install
  // (хуки возвращаются артефактами адаптеров claude/codex); import CLAUDE.md и неизвестные item — на setup.sh.
  if (agent === 'opencode') return installCmd('opencode')
  if (item === 'import') return script('setup.sh')
  if (item === 'marketplace' || item.startsWith('hook:') || item.startsWith('plugin:')) return installCmd(agent)
  if (item.startsWith('dependency:')) return script('dependencies/install.sh') // точное предписание, как раньше
  return script('setup.sh')
}
