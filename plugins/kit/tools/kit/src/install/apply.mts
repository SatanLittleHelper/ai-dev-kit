import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { projectArtifacts, type Adapter } from '../adapter.mts'
import { createClaudeAdapter } from '../adapters/claude.mts'
import { createCodexAdapter } from '../adapters/codex.mts'
import { createOpenCodeAdapter } from '../adapters/opencode.mts'
import { KIT_PATH } from '../adapters/shared.mts'
import { ruleImports } from '../generate.mts'
import { DELIVERY_KINDS } from '../project.mts'
import type { Agent, RegistryEntry } from '../types.mts'

export type ApplyResult = { created: string[]; changed: string[]; unchanged: string[] }

// Управляемые выходы — то, что пишет только адаптер (инвариант писателя). Rule-источники
// читаются, но в сводку записей не попадают.
const MANAGED_FILES = ['.claude/settings.json', '.codex/config.toml', '.codex/hooks.json', 'AGENTS.md', 'CLAUDE.md', 'opencode.jsonc']

// Состояние файлов на момент записи; перечень входов — как в doctor/agents-md.mts,
// иначе block() в адаптере бросит «файл правила не передан».
export function readExistingFiles(root: string, entries: readonly RegistryEntry[]): Record<string, string> {
  const paths = [...new Set([
    ...MANAGED_FILES,
    ...[...ruleImports(entries), 'codex.md'].map(rel => `${KIT_PATH}/rules/${rel}`),
  ])]
  const files: Record<string, string> = {}
  for (const path of paths) {
    try {
      files[path] = readFileSync(join(root, path), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return files
}

// Стековый плагин агенту не передаётся, если его запись исключена из его канала
// (тот же предикат, что у requireKnown и doctor's stackSelection).
function stackFor(entries: readonly RegistryEntry[], agent: Agent, stackPlugins: readonly string[]): string[] {
  return stackPlugins.filter(name => {
    const entry = entries.find(candidate => candidate.id === name)
    return entry !== undefined && DELIVERY_KINDS.includes(entry.kind) && entry.delivery?.[agent] !== false
  })
}

export function applyArtifacts(
  root: string, agents: Agent[], entries: readonly RegistryEntry[], stackPlugins: readonly string[],
): ApplyResult {
  const existing = readExistingFiles(root, entries)
  const adapters: Record<Agent, () => Adapter> = {
    claude: () => createClaudeAdapter({ kitPath: KIT_PATH, stackPlugins: stackFor(entries, 'claude', stackPlugins) }),
    codex: () => createCodexAdapter({ kitPath: KIT_PATH, stackPlugins: stackFor(entries, 'codex', stackPlugins) }),
    opencode: () => createOpenCodeAdapter({ kitPath: KIT_PATH }),
  }
  const created: string[] = []
  const changed: string[] = []
  const written = new Set<string>()
  for (const agent of agents) {
    for (const artifact of projectArtifacts(adapters[agent](), entries, existing)) {
      if (written.has(artifact.path)) continue // AGENTS.md у codex и opencode общий и идентичен
      const target = join(root, artifact.path)
      const isCreate = !existsSync(target)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, artifact.content)
      written.add(artifact.path)
      existing[artifact.path] = artifact.content
      ;(isCreate ? created : changed).push(artifact.path)
    }
  }
  return { created, changed, unchanged: MANAGED_FILES.filter(path => !written.has(path)) }
}
