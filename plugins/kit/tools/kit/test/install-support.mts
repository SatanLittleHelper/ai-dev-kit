import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'
import { REPO_ROOT, write, writeRegistry } from './fixtures.mts'

export { writeRegistry }
export const KIT = '.claude/ai-dev-kit'
export const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8')

const bin = mkdtempSync(join(tmpdir(), 'kit-install-bin-'))
after(() => rmSync(bin, { recursive: true, force: true }))
symlinkSync(process.execPath, join(bin, 'node'))
for (const name of ['claude', 'codex']) {
  writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$KIT_STUB_STATE.${name}"\n`)
  chmodSync(join(bin, name), 0o755)
}
writeFileSync(join(bin, 'git'), [
  '#!/bin/sh', 'case "$*" in',
  '  "rev-parse --show-toplevel") pwd -P;;',
  '  "rev-parse --git-path hooks") echo .git/hooks;;',
  '  "config --get submodule.recurse") echo true;;',
  '  *) echo "Unexpected git call: $*" >&2; exit 1;;', 'esac',
].join('\n'))
chmodSync(join(bin, 'git'), 0o755)

export function installProject(seed: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-install-')))
  after(() => rmSync(root, { recursive: true, force: true }))
  const no_modules = (src: string): boolean => !src.includes('node_modules')
  for (const dir of ['mods', 'rules', 'registry', '.claude-plugin', 'dependencies', 'defaults', 'plugins'])
    cpSync(join(REPO_ROOT, dir), join(root, KIT, dir), { recursive: true, filter: no_modules })
  mkdirSync(join(root, '.git'))
  for (const [path, content] of Object.entries(seed)) write(root, path, content)
  return root
}

export const journal = (root: string, name: 'claude' | 'codex'): string[] => {
  try { return read(root, `.git/state.${name}`).trim().split('\n').filter(Boolean) } catch { return [] }
}

export function runWrapper(root: string, script: string, ...args: string[]): { code: number; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, KIT_STUB_STATE: join(root, '.git/state'), HOME: root }
  const r = spawnSync('bash', [join(KIT, script), ...args], { cwd: root, env, encoding: 'utf8', input: '' })
  return { code: r.status ?? -1, stderr: r.stderr }
}
