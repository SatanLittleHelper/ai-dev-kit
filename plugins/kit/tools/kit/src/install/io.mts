import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { SUBMODULE, UpdateBlocked } from '../update-config.mts'
import type { Runner } from '../update.mts'

export function gitRoot(runner: Runner, cwd: string): string {
  const top = runner.run('git', ['rev-parse', '--show-toplevel'], cwd, { readOnly: true })
  if (top.code !== 0) throw new UpdateBlocked('это не git-репозиторий') // вне git — блокировка (код 2), констрейн и код согласованы
  const out = top.stdout.trim()
  return realpathSync(out || cwd) // fallback на cwd — только code===0 && пустой stdout (noRunner в тестах install)
}

// Конфиги потребителей + AGENTS.md; адаптер agents-md требует ПОЛНУЮ цепочку @import-файлов правил из кита
// (adapters/agents-md.mts бросает «не передан адаптеру» на пропуске) — читаем всё под rules/ в рекурсивном обходе.
const EXISTING = ['.claude/settings.json', 'CLAUDE.md', '.codex/config.toml', '.codex/hooks.json', 'opencode.jsonc', 'package.json', 'AGENTS.md']

export function readExisting(root: string): Record<string, string> {
  const files: Record<string, string> = {}
  for (const rel of EXISTING) { const p = join(root, rel); if (existsSync(p)) files[rel] = readFileSync(p, 'utf8') }
  const rulesDir = join(root, SUBMODULE, 'rules')
  if (existsSync(rulesDir)) for (const rel of readdirSync(rulesDir, { recursive: true, encoding: 'utf8' }).map(String)) {
    const p = join(rulesDir, rel)
    if (rel.endsWith('.md') && statSync(p).isFile()) files[`${SUBMODULE}/rules/${rel}`] = readFileSync(p, 'utf8')
  }
  return files
}
