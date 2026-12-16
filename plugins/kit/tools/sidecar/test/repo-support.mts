import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fakeOpencode } from './fake-opencode.mts'
import { tmp } from './helpers.mts'

export const main = fileURLToPath(new URL('../cli/main.mts', import.meta.url))

export interface Repo { cwd: string; doc: string; plan: string; log: string; env: Record<string, string> }

// Репозиторий с профилем `oc` (агент opencode, модель p/m) и фейком opencode; таймаут пробы сокращён до 5 секунд.
export function opencodeRepo(t: { after: (fn: () => void) => void }, profile: Record<string, unknown> = {}): Repo {
  const cwd = tmp('sidecar-oc-')
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  spawnSync('git', ['init', '-q'], { cwd })
  for (const [dir, file, text] of [['docs', 'x.md', '# Doc'], ['plans', 'x.md', '# Plan']]) {
    mkdirSync(join(cwd, dir), { recursive: true })
    writeFileSync(join(cwd, dir, file), text)
  }
  mkdirSync(join(cwd, '.claude'), { recursive: true })
  writeFileSync(join(cwd, '.claude', 'dev-conventions.json'), JSON.stringify({ sidecar: { profile: 'oc', profiles: { oc: { agent: 'opencode', model: 'p/m', ...profile } } } }))
  // Журнал фейка лежит вне рабочей копии, чтобы не попадать в `git status`.
  const logDir = tmp('sidecar-oc-log-')
  t.after(() => rmSync(logDir, { recursive: true, force: true }))
  const log = join(logDir, 'fake.log')
  return { cwd, doc: 'docs/x.md', plan: 'plans/x.md', log, env: { SIDECAR_BIN_OPENCODE: fakeOpencode(cwd), FAKE_LOG: log, SIDECAR_TEST_PROBE_TIMEOUT_MS: '5000' } }
}

export const sidecar = (repo: Repo, args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [main, ...args], { cwd: repo.cwd, encoding: 'utf8', env: { ...process.env, ...repo.env, ...env } })
