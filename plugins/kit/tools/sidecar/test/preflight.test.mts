import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { SidecarError } from '../src/common.mts'
import { cacheKey, cachePath, ensureReachable, type PreflightOutcome, type ProbeSubject } from '../src/preflight.mts'
import { fakeLog, fakeOpencode } from './fake-opencode.mts'
import { tmp } from './helpers.mts'

const cwd = tmp('sidecar-preflight-')
const log = join(cwd, 'fake.log')
const pidFile = join(cwd, 'fake.pid')
process.env.SIDECAR_BIN_OPENCODE = fakeOpencode(cwd)
process.env.FAKE_LOG = log
process.env.FAKE_PID_FILE = pidFile

const subject = (over: Partial<ProbeSubject> = {}): ProbeSubject => ({ profile: 'oc', agent: 'opencode', model: 'p/m', effort: 'medium', extra: {}, ...over })
const probes = () => fakeLog(log).filter((entry) => entry.probe).length
const T0 = Date.UTC(2026, 11, 16, 10, 0, 0)
const MIN = 60_000
const passed = (outcome: PreflightOutcome) => {
  if (outcome.skipped) assert.fail('проба пропущена')
  return outcome
}
const failure = async (promise: Promise<unknown>): Promise<SidecarError> => {
  const error = await promise.then(() => null, (e: unknown) => e)
  assert.ok(error instanceof SidecarError, `ожидался SidecarError, получено: ${String(error)}`)
  return error
}

beforeEach(() => {
  rmSync(log, { force: true })
  rmSync(join(cwd, '.sidecar'), { recursive: true, force: true })
  for (const name of ['FAKE_MODE', 'FAKE_SLEEP_MS']) delete process.env[name]
})

test('U1: успешная проба возвращает время ответа и пишет кэш на профиль и модель', async () => {
  const outcome = passed(await ensureReachable({ cwd, subject: subject(), pinned: false, now: () => T0 }))
  assert.equal(outcome.cached, false)
  assert.ok(outcome.elapsedMs >= 0)
  assert.equal(probes(), 1)
  const cache = JSON.parse(readFileSync(cachePath(cwd), 'utf8'))
  assert.equal(cache.ok[cacheKey(subject())], T0)
})

test('U2: codex, claude и subagent пробы не получают', async () => {
  for (const agent of ['codex', 'claude', 'subagent']) {
    const outcome = await ensureReachable({ cwd, subject: subject({ agent }), pinned: false })
    assert.deepEqual(outcome, { skipped: true, reason: 'agent-not-opencode' })
  }
  assert.equal(fakeLog(log).length, 0)
})

test('U3: нет ответа за таймаут пробы: код 2, процесс пробы остановлен, чужие процессы целы', async () => {
  process.env.FAKE_MODE = 'silent'
  const bystander = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' })
  try {
    let settled = false
    const outcome = failure(ensureReachable({ cwd, subject: subject(), pinned: false, probeTimeoutMs: 400 }).finally(() => { settled = true }))
    await sleep(150)
    assert.equal(settled, false, 'до таймаута проба ещё идёт')
    const error = await outcome
    assert.equal(error.exitCode, 2)
    assert.match(error.message, /«oc»/)
    assert.match(error.message, /нет ответа/)
    assert.match(error.hint ?? '', /--profile codex/)
    const probePid = Number(readFileSync(pidFile, 'utf8'))
    await sleep(100)
    assert.throws(() => process.kill(probePid, 0), 'процесс пробы остановлен')
    assert.doesNotThrow(() => process.kill(bystander.pid!, 0), 'чужой процесс не тронут')
  } finally {
    bystander.kill() // процесс запущен этим тестом
  }
})

test('U5: ненулевой код выхода — ошибка с кодом выхода и hint', async () => {
  process.env.FAKE_MODE = 'exit1'
  const error = await failure(ensureReachable({ cwd, subject: subject(), pinned: false }))
  assert.equal(error.exitCode, 2)
  assert.match(error.message, /code 1/)
  assert.match(error.message, /host unreachable/, 'последняя строка stderr агента попала в причину')
  assert.doesNotMatch(error.message, /\(check /)
  assert.ok(error.hint)
})

test('U6: ошибка адаптера сохраняет имя профиля и причину', async () => {
  process.env.FAKE_MODE = 'adapter-error'
  const error = await failure(ensureReachable({ cwd, subject: subject(), pinned: false }))
  assert.equal(error.exitCode, 2)
  assert.match(error.message, /«oc»/)
  assert.match(error.message, /ECONNREFUSED/)
  assert.ok(error.hint)
})

test('U7: пустой ответ при коде 0 — ошибка «пустой ответ»', async () => {
  process.env.FAKE_MODE = 'blank'
  const error = await failure(ensureReachable({ cwd, subject: subject(), pinned: false }))
  assert.equal(error.exitCode, 2)
  assert.match(error.message, /пустой ответ/)
})

test('U8: повторный круг в пределах 10 минут идёт без пробы', async () => {
  await ensureReachable({ cwd, subject: subject(), pinned: false, now: () => T0 })
  const again = passed(await ensureReachable({ cwd, subject: subject(), pinned: false, now: () => T0 + 9 * MIN }))
  assert.equal(again.cached, true)
  assert.equal(probes(), 1)
})

test('U10: кэш истёк — проба запускается заново', async () => {
  await ensureReachable({ cwd, subject: subject(), pinned: false, now: () => T0 })
  const again = passed(await ensureReachable({ cwd, subject: subject(), pinned: false, now: () => T0 + 10 * MIN + 1000 }))
  assert.equal(again.cached, false)
  assert.equal(probes(), 2)
})

test('U11: другая модель или профиль — новая проба', async () => {
  await ensureReachable({ cwd, subject: subject({ model: 'p/m1' }), pinned: false, now: () => T0 })
  await ensureReachable({ cwd, subject: subject({ model: 'p/m2' }), pinned: false, now: () => T0 })
  await ensureReachable({ cwd, subject: subject({ profile: 'other', model: 'p/m1' }), pinned: false, now: () => T0 })
  assert.equal(probes(), 3)
})

test('U12: модель не разрешена — кэша нет, проба перед каждым кругом', async () => {
  await ensureReachable({ cwd, subject: subject({ model: null }), pinned: false, now: () => T0 })
  await ensureReachable({ cwd, subject: subject({ model: null }), pinned: false, now: () => T0 })
  assert.equal(probes(), 2)
  assert.equal(existsSync(cachePath(cwd)), false)
})

test('U13: сбой не кэшируется', async () => {
  process.env.FAKE_MODE = 'exit1'
  await failure(ensureReachable({ cwd, subject: subject(), pinned: false, now: () => T0 }))
  assert.equal(existsSync(cachePath(cwd)), false)
  process.env.FAKE_MODE = 'ok'
  const outcome = passed(await ensureReachable({ cwd, subject: subject(), pinned: false, now: () => T0 }))
  assert.equal(outcome.cached, false)
  assert.equal(probes(), 2)
})

test('U14: hint для нового запуска и для начатого прогона различаются', async () => {
  process.env.FAKE_MODE = 'exit1'
  const fresh = await failure(ensureReachable({ cwd, subject: subject(), pinned: false }))
  assert.match(fresh.hint ?? '', /--profile codex/)
  const pinned = await failure(ensureReachable({ cwd, subject: subject(), pinned: true }))
  assert.match(pinned.hint ?? '', /reset/)
  assert.match(pinned.hint ?? '', /git status/)
  assert.doesNotMatch(pinned.hint ?? '', /--profile/)
})
