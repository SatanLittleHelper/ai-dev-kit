import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'
import type { Artifact } from '../src/adapter.mts'
import { loadRegistry } from '../src/registry.mts'
import type { RegistryEntry } from '../src/types.mts'
import { REPO_ROOT, write } from './fixtures.mts'

export const KIT = '.claude/ai-dev-kit'

export function entries(): RegistryEntry[] {
  const registry = loadRegistry(REPO_ROOT)
  if (!registry.ok) throw new Error(registry.message)
  return registry.entries as RegistryEntry[]
}

export function kitFiles(kitPath = KIT): Record<string, string> {
  const files: Record<string, string> = {}
  for (const rel of readdirSync(join(REPO_ROOT, 'rules'), { recursive: true, encoding: 'utf8' })) {
    if (rel.endsWith('.md')) files[`${kitPath}/rules/${rel}`] = readFileSync(join(REPO_ROOT, 'rules', rel), 'utf8')
  }
  return files
}

// Временный проект с локальной копией кита; сеть не нужна.
export function makeProject(seed: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'kit-adapter-'))
  after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of ['mods', 'rules', 'registry', '.claude-plugin']) {
    cpSync(join(REPO_ROOT, dir), join(root, KIT, dir), { recursive: true })
  }
  const vendor = 'plugins/kit/tools/kit/src/vendor/smol-toml'
  cpSync(join(REPO_ROOT, vendor), join(root, KIT, vendor), { recursive: true })
  for (const [path, content] of Object.entries(seed)) write(root, path, content)
  // Установщикам достаточно, чтобы git rev-parse нашёл корень проекта.
  write(root, '.git/HEAD', 'ref: refs/heads/main\n')
  mkdirSync(join(root, '.git/refs'))
  mkdirSync(join(root, '.git/objects'))
  return root
}

// PATH без CLI агентов: установщики пишут только файлы проекта.
const bin = mkdtempSync(join(tmpdir(), 'kit-adapter-bin-'))
after(() => rmSync(bin, { recursive: true, force: true }))
symlinkSync(process.execPath, join(bin, 'node'))

export function run(root: string, script: string, ...args: string[]): void {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:/usr/bin:/bin` }
  delete env.AI_DEV_KIT_REPO
  const result = spawnSync('bash', [join(KIT, script), ...args], { cwd: root, env, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${script}: ${result.stderr}`)
}

export const CLAUDE_FILES = ['.claude/settings.json', 'CLAUDE.md']
export const CODEX_FILES = ['.codex/config.toml', '.codex/hooks.json', 'AGENTS.md']

export function installClaude(root: string, ...stackPlugins: string[]): void {
  run(root, 'rules/hooks/remove-commit-rules.sh')
  run(root, 'rules/hooks/install-kit-sync.sh')
  run(root, 'rules/hooks/install-flow-guard.sh')
  run(root, 'mods/install-mods.sh', 'kit', 'quick-actions', ...stackPlugins)
}

export function installCodex(root: string, ...stackPlugins: string[]): void {
  run(root, 'rules/build-agents-md.sh')
  run(root, 'mods/install-codex-plugins.sh', 'kit', ...stackPlugins)
  run(root, 'rules/hooks/install-flow-guard.sh', '--codex')
}

export function snapshot(root: string, paths: readonly string[]): Record<string, string> {
  return Object.fromEntries(paths
    .filter(path => existsSync(join(root, path)))
    .map(path => [path, readFileSync(join(root, path), 'utf8')]))
}

// Что окажется на диске, если применить артефакты адаптера.
export function expected(before: Record<string, string>, artifacts: readonly Artifact[]): Record<string, string> {
  return { ...before, ...Object.fromEntries(artifacts.map(({ path, content }) => [path, content])) }
}
