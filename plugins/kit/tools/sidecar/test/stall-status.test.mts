import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { runBackend } from '../src/runner.mts'
import { stallInstruction } from '../src/stall.mts'
import { fakeOpencode } from './fake-opencode.mts'
import { opencodeRepo, main, sidecar } from './repo-support.mts'
import { tmp } from './helpers.mts'

const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' })
after(() => sleeper.kill()) // процесс запущен этим файлом тестов
const ID = '22222222-2222-2222-2222-222222222222'
const MIN = 60_000

// Каталоги состояния ревью и реализации с готовыми state.json и указателем задания; активность пишется отдельно.
function fixture(t: { after: (fn: () => void) => void }, agent = 'opencode') {
  const cwd = tmp('sidecar-stall-status-')
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  for (const [dir, file] of [['docs', 'x.md'], ['plans', 'x.md']]) {
    mkdirSync(join(cwd, dir), { recursive: true })
    writeFileSync(join(cwd, dir, file), '# x')
  }
  const reviewDir = join(cwd, '.doc-review', 'x')
  const implementDir = join(cwd, '.sidecar-implement', 'x')
  for (const dir of [reviewDir, implementDir]) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ agent, stall_min: 10, status: 'active' }))
  }
  writeFileSync(join(reviewDir, 'active-job.json'), JSON.stringify({ id: ID, hash: 'h', pid: sleeper.pid }))
  const silent = (ms: number) => {
    for (const dir of [reviewDir, implementDir]) writeFileSync(join(dir, 'activity.json'), JSON.stringify({ lastOutputAt: Date.now() - ms, stallMin: 10, pid: sleeper.pid, agentPid: sleeper.pid }))
  }
  const commands: [string, string[]][] = [
    ['review status', ['review', 'status', 'docs/x.md']],
    ['review wait', ['review', 'wait', 'docs/x.md', '--timeout=0']],
    ['implement status', ['implement', 'status', 'plans/x.md']],
  ]
  const answers = (only: string[] = commands.map(([name]) => name)) => commands.filter(([name]) => only.includes(name)).map(([name, args]) => {
    const run = spawnSync(process.execPath, [main, ...args], { cwd, encoding: 'utf8' })
    assert.equal(run.status, 0, `${name}: ${run.stderr}`)
    return { name, body: JSON.parse(run.stdout) }
  })
  return { cwd, reviewDir, implementDir, silent, answers }
}

test('U15: молчание достигло порога — stall есть у review status, review wait и implement status', (t) => {
  const { silent, answers } = fixture(t)
  silent(10 * MIN - 5_000)
  for (const { name, body } of answers()) assert.equal(body.stall, undefined, `${name}: до порога stall нет`)

  silent(10 * MIN + 10_000)
  for (const { name, body } of answers()) {
    assert.deepEqual([body.stall?.silentMin, body.stall?.thresholdMin, body.stall?.pid], [10, 10, sleeper.pid], name)
    assert.equal(body.instruction, stallInstruction(10), name)
  }
})

test('U23: codex и claude без изменений: ни stall, ни файла активности', async (t) => {
  const { cwd, reviewDir, answers } = fixture(t, 'codex')
  const dir = tmp('sidecar-stall-agents-')
  const bin = (name: string, body: string) => {
    const file = join(dir, name)
    writeFileSync(file, `#!/usr/bin/env node\nimport { writeFileSync } from 'node:fs'\nawait new Promise((resolve) => setTimeout(resolve, 600))\n${body}\n`, { mode: 0o755 })
    return file
  }
  process.env.SIDECAR_BIN_CODEX = bin('codex', `const a = process.argv.slice(2)\nwriteFileSync(a[a.indexOf('--output-last-message') + 1], 'VERDICT: NO_MAJOR_ISSUES')\nconsole.log(JSON.stringify({ type: 'thread.started', thread_id: '11111111-1111-1111-1111-111111111111' }))`)
  process.env.SIDECAR_BIN_CLAUDE = bin('claude', `console.log(JSON.stringify({ type: 'result', result: 'VERDICT: NO_MAJOR_ISSUES', session_id: '33333333-3333-3333-3333-333333333333' }))`)
  process.env.SIDECAR_TEST_STALL_MINUTE_MS = '100'
  t.after(() => { delete process.env.SIDECAR_TEST_STALL_MINUTE_MS })
  for (const backendId of ['codex', 'claude'] as const) {
    const file = join(reviewDir, 'activity.json')
    const finished = runBackend({
      backendId, cwd, timeoutMs: 20_000, session: null, mode: 'read', model: null, effort: 'medium', extra: {}, prompt: 'x',
      paths: { prompt: join(dir, 'p.md'), report: join(dir, `${backendId}.md`), stdout: join(dir, `${backendId}.jsonl`), settings: join(dir, 's.json') },
      activity: { file, stallMin: 1 },
    })
    await sleep(350)
    assert.equal(existsSync(file), false, `${backendId}: файл активности не создаётся`)
    for (const { body } of answers()) assert.equal(body.stall, undefined)
    await finished
  }
})

test('U24: status и wait со stall не шлют сигналов процессу, он завершается сам', async (t) => {
  const { cwd, reviewDir, answers } = fixture(t)
  rmSync(join(reviewDir, 'activity.json'), { force: true })
  const signals = join(cwd, 'signals.log')
  const release = join(cwd, 'release')
  const env = { SIDECAR_BIN_OPENCODE: fakeOpencode(cwd), FAKE_MODE: 'signals', FAKE_RELEASE_FILE: release, FAKE_SIGNAL_FILE: signals, SIDECAR_TEST_STALL_MINUTE_MS: '200', SIDECAR_TEST_ACTIVITY_INTERVAL_MS: '40' }
  Object.assign(process.env, env)
  t.after(() => { for (const name of Object.keys(env)) delete process.env[name] })

  const finished = runBackend({
    backendId: 'opencode', cwd, timeoutMs: 20_000, session: null, mode: 'read', model: 'p/m', effort: 'medium', extra: {}, prompt: 'x',
    paths: { prompt: join(cwd, 'p.md'), report: join(cwd, 'r.md'), stdout: join(cwd, 's.jsonl'), settings: join(cwd, 's.json') },
    activity: { file: join(reviewDir, 'activity.json'), stallMin: 1 },
  })
  await sleep(500)
  // Фейк удерживается живым до файла разрешения, поэтому результат не зависит от скорости запуска CLI.
  for (const { name, body } of answers(['review status', 'review wait'])) assert.ok(body.stall, `${name}: stall есть`)
  writeFileSync(release, '')
  const result = await finished
  assert.equal(existsSync(signals), false, 'процесс не получил ни одного сигнала')
  assert.match(result.text, /VERDICT/, 'процесс завершился сам')
})

test('I9: review wait с молчащим процессом возвращает pending со stall и инструкцией', async (t) => {
  const repo = opencodeRepo(t, { stallMin: 1 })
  const env = { FAKE_ROUND_MODE: 'silent', FAKE_SLEEP_MS: '2500', SIDECAR_TEST_STALL_MINUTE_MS: '300', SIDECAR_TEST_ACTIVITY_INTERVAL_MS: '40' }
  const started = sidecar(repo, ['review', 'next', repo.doc, '--background'], env)
  assert.equal(started.status, 0, started.stderr)
  await sleep(900)

  const waited = JSON.parse(sidecar(repo, ['review', 'wait', repo.doc, '--timeout=0'], env).stdout)
  assert.equal(waited.result, 'pending')
  assert.equal(waited.stall.thresholdMin, 1)
  assert.match(waited.instruction, /Сообщите пользователю/)
})

test('I12: review wait возвращается сам при простое, не дожидаясь своего таймаута', async (t) => {
  const repo = opencodeRepo(t, { stallMin: 1 })
  const env = { FAKE_ROUND_MODE: 'silent', FAKE_SLEEP_MS: '2500', SIDECAR_TEST_STALL_MINUTE_MS: '300', SIDECAR_TEST_ACTIVITY_INTERVAL_MS: '40' }
  const started = sidecar(repo, ['review', 'next', repo.doc, '--background'], env)
  assert.equal(started.status, 0, started.stderr)
  await sleep(900)

  const began = Date.now()
  const early = JSON.parse(sidecar(repo, ['review', 'wait', repo.doc], env).stdout)
  assert.ok(Date.now() - began < 2_000, 'ранний выход при простое, а не по таймауту')
  assert.equal(early.result, 'pending')
  assert.ok(early.stall)
  assert.match(early.instruction, /Сообщите пользователю/)
})

test('I13: повторный review wait в том же периоде тишины не выходит досрочно', async (t) => {
  const repo = opencodeRepo(t, { stallMin: 1 })
  const env = { FAKE_ROUND_MODE: 'silent', FAKE_SLEEP_MS: '2500', SIDECAR_TEST_STALL_MINUTE_MS: '300', SIDECAR_TEST_ACTIVITY_INTERVAL_MS: '40' }
  const started = sidecar(repo, ['review', 'next', repo.doc, '--background'], env)
  assert.equal(started.status, 0, started.stderr)
  await sleep(900)

  assert.ok(JSON.parse(sidecar(repo, ['review', 'wait', repo.doc], env).stdout).stall, 'первый вызов выходит досрочно')
  assert.equal(JSON.parse(sidecar(repo, ['review', 'wait', repo.doc], env).stdout).verdict, 'NO_MAJOR_ISSUES')
})

test('I10: implement status с молчащим процессом возвращает stall, состояние не меняется', async (t) => {
  const repo = opencodeRepo(t, { stallMin: 1 })
  const env = { ...process.env, ...repo.env, FAKE_ROUND_MODE: 'silent', FAKE_SLEEP_MS: '2500', SIDECAR_TEST_STALL_MINUTE_MS: '300', SIDECAR_TEST_ACTIVITY_INTERVAL_MS: '40' }
  const child = spawn(process.execPath, [main, 'implement', 'start', repo.plan], { cwd: repo.cwd, env, stdio: 'ignore' })
  const closed = new Promise((resolve) => child.on('close', resolve))
  const activity = join(repo.cwd, '.sidecar-implement', 'x', 'activity.json')
  const deadline = Date.now() + 5000
  while (!existsSync(activity) && Date.now() < deadline) await sleep(20)
  await sleep(700)

  const statePath = join(repo.cwd, '.sidecar-implement', 'x', 'state.json')
  const before = readFileSync(statePath, 'utf8')
  const status = spawnSync(process.execPath, [main, 'implement', 'status', repo.plan], { cwd: repo.cwd, env, encoding: 'utf8' })
  assert.equal(status.status, 0, status.stderr)
  const body = JSON.parse(status.stdout)
  assert.equal(body.stall.thresholdMin, 1)
  assert.match(body.instruction, /Сообщите пользователю/)
  assert.equal(readFileSync(statePath, 'utf8'), before, 'состояние прогона не изменено')
  await closed
})
