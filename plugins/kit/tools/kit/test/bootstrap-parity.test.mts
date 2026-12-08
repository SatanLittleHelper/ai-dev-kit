import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { kitCopyProject, KIT, kitInstall, read, shEnv, treeSnapshot } from './doctor-support.mts'

const ANGULAR = { 'package.json': '{"dependencies":{"@angular/core":"^17.0.0"}}' }

test('I2 тонкий бутстрап setup.sh даёт то же дерево, что прямой kit install', () => {
  const bootstrap = kitCopyProject(ANGULAR)
  const direct = kitCopyProject(ANGULAR)
  const r = spawnSync('bash', [join(KIT, 'setup.sh'), '--agents', 'claude,codex,opencode'], {
    cwd: bootstrap,
    env: { ...shEnv(bootstrap), GIT_TERMINAL_PROMPT: '0' },
    encoding: 'utf8',
    input: '',
    timeout: 180_000,
  })
  assert.equal(r.status, 0, `setup.sh: код ${r.status}\n${r.stdout}\n${r.stderr}`)
  const installed = kitInstall(direct, ['--agents', 'claude,codex,opencode'])
  assert.equal(installed.code, 0, `${installed.stdout}\n${installed.stderr}`)
  assert.deepEqual(treeSnapshot(bootstrap), treeSnapshot(direct))
  // Машинные эффекты не удвоены: каждый плагин записан в state ровно один раз, submodule не подтягивался.
  for (const agent of ['claude', 'codex']) {
    const state = read(bootstrap, `.git/doctor-state.${agent}`)
    const lines = state.trim().split('\n').filter(Boolean)
    assert.deepEqual(lines, [...new Set(lines)], agent)
  }
  assert.equal(existsSync(join(bootstrap, '.git/doctor-state.git-update')), false)
})
