import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isObject } from './types.mts'

export const CODEX_COMMAND = 'node "${PLUGIN_ROOT}/hooks/codex.mts"'
export const isFile = (path: string): boolean => { try { return statSync(path).isFile() } catch { return false } }
const json = (path: string): unknown => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined } }
const runs = (groups: unknown, matcher?: string): boolean => Array.isArray(groups) && groups.some(group =>
  isObject(group) && (matcher === undefined || group.matcher === matcher) && Array.isArray(group.hooks)
  && group.hooks.some(hook => isObject(hook) && hook.type === 'command' && hook.command === CODEX_COMMAND))

// Пустой результат — декларация рабочая.
export function declaredHookProblems(agent: 'claude' | 'codex', dir: string): string[] {
  const problems: string[] = []
  if (agent === 'claude') {
    const hooks = json(join(dir, 'hooks/hooks.json'))
    if (!isObject(hooks) || !Array.isArray(hooks.modules) || !hooks.modules.includes('./register.ts')) problems.push('hooks/hooks.json: модуль ./register.ts')
    if (!isFile(join(dir, 'hooks/register.ts'))) problems.push('hooks/register.ts')
    return problems
  }
  const manifest = json(join(dir, '.codex-plugin/plugin.json'))
  if (!isObject(manifest) || manifest.hooks !== './hooks/codex-hooks.json') problems.push('.codex-plugin/plugin.json: декларация хуков')
  const hooks = json(join(dir, 'hooks/codex-hooks.json'))
  const events = isObject(hooks) && isObject(hooks.hooks) ? hooks.hooks : {}
  if (!(runs(events.UserPromptSubmit) && runs(events.PreToolUse, '^Bash$'))) problems.push('hooks/codex-hooks.json: нет команд хуков')
  if (!isFile(join(dir, 'hooks/codex.mts'))) problems.push('hooks/codex.mts')
  return problems
}
