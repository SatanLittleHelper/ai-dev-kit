import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

export const ROOT = resolve(import.meta.dirname, '../../../../..')
const PATHS = ['plugins/kit', 'registry', '.claude-plugin', '.agents', 'rules', 'mods', 'dependencies', 'defaults', 'setup.sh', 'opencode.jsonc']

export function sandbox(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'kit-sandbox-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const path of PATHS) cpSync(join(ROOT, path), join(dir, path), { recursive: true, filter: source => !source.includes('node_modules') })
  return dir
}
export const run = (dir: string, ...args: string[]) =>
  spawnSync(process.execPath, [join(dir, 'plugins/kit/tools/kit/cli/main.mts'), ...args], { cwd: dir, encoding: 'utf8' })
