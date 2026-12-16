import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fakeLog } from './fake-opencode.mts'
import { opencodeRepo, sidecar } from './repo-support.mts'

const ID = '11111111-1111-1111-1111-111111111111'
const jobFiles = (cwd: string) => existsSync(join(cwd, '.doc-review', 'x')) ? readdirSync(join(cwd, '.doc-review', 'x')).filter((name) => /^(active-job|job-)/.test(name)) : []
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid!

test('U4: ошибка пробы приходит в пределах таймаута пробы плюс накладные, а не по дедлайну круга', (t) => {
  const repo = opencodeRepo(t)
  const started = Date.now()
  const run = sidecar(repo, ['review', 'next', repo.doc], { FAKE_MODE: 'silent', SIDECAR_TEST_PROBE_TIMEOUT_MS: '600' })
  const elapsed = Date.now() - started
  assert.equal(run.status, 2, run.stderr)
  assert.ok(elapsed < 600 + 15_000, `ошибка пришла за ${elapsed} мс`)
  const envelope = JSON.parse(run.stdout)
  assert.equal(envelope.ok, false)
  assert.ok(envelope.hint)
  assert.equal(existsSync(join(repo.cwd, '.doc-review', 'x', 'state.json')), false, 'состояние не создано')
})

test('I2: next --background, хост недоступен, задания нет', (t) => {
  const repo = opencodeRepo(t)
  const run = sidecar(repo, ['review', 'next', repo.doc, '--background'], { FAKE_MODE: 'exit1' })
  assert.equal(run.status, 2, run.stderr)
  const envelope = JSON.parse(run.stdout)
  assert.equal(envelope.ok, false)
  assert.ok(envelope.hint)
  assert.deepEqual(jobFiles(repo.cwd), [], 'указатель и файлы задания не созданы')
  const wait = sidecar(repo, ['review', 'wait', repo.doc, '--timeout=0'])
  assert.equal(JSON.parse(wait.stdout).error, 'review job not found')
})

test('I3: next --background при мёртвом задании не трогает указатель и состояние', (t) => {
  const repo = opencodeRepo(t)
  const dir = join(repo.cwd, '.doc-review', 'x')
  mkdirSync(dir, { recursive: true })
  const pointer = JSON.stringify({ id: ID, hash: 'stale', pid: deadPid() })
  writeFileSync(join(dir, 'active-job.json'), pointer)
  writeFileSync(join(dir, `job-${ID}.json`), '{}')
  const before = readdirSync(dir).sort()

  const run = sidecar(repo, ['review', 'next', repo.doc, '--background'], { FAKE_MODE: 'exit1' })
  assert.equal(run.status, 2, run.stderr)
  assert.equal(readFileSync(join(dir, 'active-job.json'), 'utf8'), pointer)
  assert.deepEqual(readdirSync(dir).sort().filter((name) => name !== 'launch'), before)
  assert.equal(existsSync(join(dir, 'state.json')), false)
  const wait = sidecar(repo, ['review', 'wait', repo.doc, '--timeout=0'])
  assert.equal(JSON.parse(wait.stdout).error, 'review process exited without a result')
})

test('I4: живое задание, истёкший кэш, недоступный хост — прежний pending без пробы', (t) => {
  const repo = opencodeRepo(t)
  const dir = join(repo.cwd, '.doc-review', 'x')
  mkdirSync(dir, { recursive: true })
  const worker = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' })
  t.after(() => worker.kill()) // процесс запущен этим тестом
  const hash = createHash('sha256').update(readFileSync(join(repo.cwd, repo.doc))).digest('hex')
  writeFileSync(join(dir, 'active-job.json'), JSON.stringify({ id: ID, hash, pid: worker.pid }))

  const run = sidecar(repo, ['review', 'next', repo.doc, '--background'], { FAKE_MODE: 'exit1' })
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(JSON.parse(run.stdout), { result: 'pending', id: ID })
  assert.equal(fakeLog(repo.log).length, 0, 'фейк opencode не запускался')
})

test('I14: поведение воркера не изменилось: мёртвое задание, замещённое задание, повторный next', (t) => {
  const repo = opencodeRepo(t)
  const dir = join(repo.cwd, '.doc-review', 'x')
  mkdirSync(dir, { recursive: true })
  const pointer = (id: string) => writeFileSync(join(dir, 'active-job.json'), JSON.stringify({ id, hash: 'stale', pid: deadPid() }))

  pointer(ID)
  assert.equal(JSON.parse(sidecar(repo, ['review', 'wait', repo.doc, '--timeout=0']).stdout).error, 'review process exited without a result')

  pointer('22222222-2222-2222-2222-222222222222')
  assert.equal(JSON.parse(sidecar(repo, ['review', 'wait', repo.doc, `--id=${ID}`, '--timeout=0']).stdout).error, 'review job not found')

  const restart = sidecar(repo, ['review', 'next', repo.doc, '--background'])
  assert.equal(restart.status, 0, restart.stderr)
  const started = JSON.parse(restart.stdout)
  assert.equal(started.result, 'pending')
  assert.notEqual(started.id, '22222222-2222-2222-2222-222222222222')
  assert.equal(JSON.parse(readFileSync(join(dir, 'active-job.json'), 'utf8')).id, started.id)
  assert.equal(JSON.parse(sidecar(repo, ['review', 'wait', repo.doc]).stdout).verdict, 'NO_MAJOR_ISSUES')
})

test('завершённый прогон при недоступном хосте отвечает прежним «review already finished», а не ошибкой пробы', (t) => {
  const repo = opencodeRepo(t)
  const dir = join(repo.cwd, '.doc-review', 'x')
  mkdirSync(dir, { recursive: true })
  const finished = { status: 'converged', agent: 'opencode', profile: 'oc', model: 'p/m', effort: 'medium', iter: 1, max: 3, doc_path: repo.doc }
  writeFileSync(join(dir, 'state.json'), JSON.stringify(finished))

  const foreground = sidecar(repo, ['review', 'next', repo.doc], { FAKE_MODE: 'exit1' })
  assert.notEqual(foreground.status, 0)
  assert.match(JSON.parse(foreground.stdout).error, /review already finished with status=converged/)

  // Фоновый старт состояния не проверял и раньше: он отвечает pending, а проба не подменяет ответ ошибкой недоступности.
  const background = sidecar(repo, ['review', 'next', repo.doc, '--background'], { FAKE_MODE: 'exit1' })
  assert.equal(background.status, 0, background.stderr)
  assert.equal(JSON.parse(background.stdout).result, 'pending')
})
