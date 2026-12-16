import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { cacheKey, cachePath } from '../src/preflight.mts'
import { fakeLog } from './fake-opencode.mts'
import { opencodeRepo, sidecar } from './repo-support.mts'

const status = (cwd: string) => spawnSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' }).stdout

test('U9: resume использует тот же ключ кэша: без пробы при 5 минутах, с пробой при 11', (t) => {
  const repo = opencodeRepo(t)
  const started = sidecar(repo, ['implement', 'start', repo.plan], { FAKE_TEXT: 'работаю дальше' })
  assert.equal(started.status, 0, started.stderr)
  const probes = () => fakeLog(repo.log).filter((entry) => entry.probe).length
  assert.equal(probes(), 1)
  const age = (minutes: number) => writeFileSync(cachePath(repo.cwd), JSON.stringify({ ok: { [cacheKey({ profile: 'oc', agent: 'opencode', model: 'p/m', effort: 'medium', extra: {} })]: Date.now() - minutes * 60_000 } }))

  age(5)
  assert.equal(sidecar(repo, ['implement', 'resume', repo.plan], { FAKE_TEXT: 'работаю дальше' }).status, 0)
  assert.equal(probes(), 1, 'запись действует: пробы нет')

  age(11)
  assert.equal(sidecar(repo, ['implement', 'resume', repo.plan], { FAKE_TEXT: 'работаю дальше' }).status, 0)
  assert.equal(probes(), 2, 'запись истекла: проба заново')
})

test('I1: после успешной пробы круг стартует: review next, next --background, implement start', (t) => {
  const repo = opencodeRepo(t)
  writeFileSync(join(repo.cwd, 'docs', 'y.md'), '# Doc y')

  const sync = sidecar(repo, ['review', 'next', repo.doc])
  assert.equal(sync.status, 0, sync.stderr)
  assert.equal(JSON.parse(sync.stdout).verdict, 'NO_MAJOR_ISSUES')

  const background = sidecar(repo, ['review', 'next', 'docs/y.md', '--background'])
  assert.equal(background.status, 0, background.stderr)
  assert.equal(JSON.parse(background.stdout).result, 'pending')
  assert.equal(JSON.parse(sidecar(repo, ['review', 'wait', 'docs/y.md']).stdout).verdict, 'NO_MAJOR_ISSUES')

  const implement = sidecar(repo, ['implement', 'start', repo.plan])
  assert.equal(implement.status, 0, implement.stderr)
  assert.equal(JSON.parse(implement.stdout).checkpoint, 1)

  const entries = fakeLog(repo.log)
  assert.equal(entries.filter((entry) => entry.probe).length, 1, 'проба одна: дальше действует кэш')
  assert.equal(entries.filter((entry) => !entry.probe).length, 3, 'три круга')
})

test('I5: implement start при недоступном хосте — код 2, ни состояния, ни правок рабочей копии', (t) => {
  const repo = opencodeRepo(t)
  const before = status(repo.cwd)
  const run = sidecar(repo, ['implement', 'start', repo.plan], { FAKE_MODE: 'exit1' })
  assert.equal(run.status, 2, run.stderr)
  const envelope = JSON.parse(run.stdout)
  assert.equal(envelope.ok, false)
  assert.ok(envelope.hint)
  assert.equal(existsSync(join(repo.cwd, '.sidecar-implement', 'x', 'state.json')), false)
  assert.equal(status(repo.cwd), before)
  assert.equal(existsSync(join(repo.cwd, '.gitignore')), false)
})
