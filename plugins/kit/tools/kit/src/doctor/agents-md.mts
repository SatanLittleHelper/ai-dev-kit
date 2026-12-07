import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { agentsMd, START } from '../adapters/agents-md.mts'
import { KIT_PATH } from '../adapters/shared.mts'
import { ruleImports } from '../generate.mts'
import { usesPrettier } from '../update-config.mts'
import type { Agent } from '../types.mts'
import { script } from './fix.mts'
import { check, type DoctorCheck } from './report.mts'
import type { Context } from './written.mts'

export function agentsMdCheck(agent: Agent, { root, entries, runner }: Context): DoctorCheck {
  const result = (status: DoctorCheck['status'], message: string, fix: string | null = null) =>
    check(agent, 'written', 'agents-md', status, `AGENTS.md: ${message}`, fix)
  const fix = script('rules/build-agents-md.sh')
  const existing: Record<string, string> = {}
  let paths: string[]
  try {
    paths = ['AGENTS.md', ...[...ruleImports(entries), 'codex.md'].map(rel => `${KIT_PATH}/rules/${rel}`)]
  } catch (error) {
    return result('error', (error as Error).message, 'проверьте rule:RULES.imports в реестре кита')
  }
  for (const path of paths) {
    try {
      existing[path] = readFileSync(join(root, path), 'utf8')
    } catch (error) {
      if (path === 'AGENTS.md' && (error as NodeJS.ErrnoException).code === 'ENOENT') continue
      return result('error', `${path}: ${(error as Error).message}`, `проверьте ${path}`)
    }
  }
  const current = existing['AGENTS.md']
  if (!current?.includes(START)) return result('error', 'нет блока кита', fix)
  let next: ReturnType<typeof agentsMd>[number] | undefined
  try {
    next = agentsMd(entries, existing, KIT_PATH)[0]
  } catch (error) {
    return result('error', (error as Error).message, fix)
  }
  if (!next) return result('ok', 'блок кита актуален')
  // После kit update проект с Prettier переформатирует файл: сравниваем в том же виде.
  try {
    if (usesPrettier(root)) {
      const formatted = runner.run(join(root, 'node_modules/.bin/prettier'), ['--stdin-filepath', 'AGENTS.md'], root,
        { input: next.content, timeout: 5_000, readOnly: true })
      if (formatted.code !== 0) return result('unchecked', `Prettier не запустился: ${formatted.stderr.trim()}`)
      if (formatted.stdout === current) return result('ok', 'блок кита актуален')
    }
  } catch (error) {
    return result('unchecked', (error as Error).message)
  }
  return result('warning', 'блок кита устарел', fix)
}
