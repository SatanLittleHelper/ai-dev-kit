import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent } from '../types.mts'

// Кандидаты агентов по файлам проекта, когда выбор не задан аргументом и не записан в dev-conventions.
export function detectAgents(root: string): Agent[] {
  return [
    'claude',
    ...(existsSync(join(root, '.codex')) ? ['codex' as const] : []),
    ...(existsSync(join(root, 'opencode.jsonc')) ? ['opencode' as const] : []),
  ]
}
