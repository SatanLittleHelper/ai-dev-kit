import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { runBackend } from '../src/runner.mts'
import { readStall, stallInstruction } from '../src/stall.mts'
import { fakeOpencode } from './fake-opencode.mts'
import { tmp } from './helpers.mts'

let dir: string
const activityFile = () => join(dir, 'activity.json')
const lastOutputAt = (): number => JSON.parse(readFileSync(activityFile(), 'utf8')).lastOutputAt
const TUNED = ['FAKE_MODE', 'FAKE_SLEEP_MS', 'FAKE_TICK_MS', 'SIDECAR_TEST_ACTIVITY_INTERVAL_MS', 'SIDECAR_TEST_STALL_MINUTE_MS']

const run = (stallMin = 1) => runBackend({
  backendId: 'opencode', cwd: dir, timeoutMs: 20_000, session: null, mode: 'read', model: 'p/m', effort: 'medium', extra: {}, prompt: 'x',
  paths: { prompt: join(dir, 'p.md'), report: join(dir, 'r.md'), stdout: join(dir, 's.jsonl'), settings: join(dir, 'settings.json') },
  activity: { file: activityFile(), stallMin },
})

beforeEach(() => {
  dir = tmp('sidecar-stall-')
  process.env.SIDECAR_BIN_OPENCODE = fakeOpencode(dir)
  process.env.SIDECAR_TEST_ACTIVITY_INTERVAL_MS = '40'
})
afterEach(() => { for (const name of TUNED) delete process.env[name] })

test('U16: инструкция требует сообщить пользователю и не разрешает остановку без согласия', () => {
  const text = stallInstruction(12)
  assert.match(text, /Сообщите пользователю/)
  assert.match(text, /молчит 12 мин/)
  assert.match(text, /ждать \(круг остановит общий дедлайн\)/)
  assert.match(text, /прервать по решению пользователя/)
  assert.match(text, /только после согласия пользователя/)
  assert.match(text, /только для процессов, которые вы запустили/)
  assert.match(text, /reset/)
  assert.match(text, /--profile codex/)
})

test('U17: молчание меньше порога — stall нет; на пороге плюс 10 секунд — есть', async () => {
  process.env.FAKE_MODE = 'silent'
  process.env.FAKE_SLEEP_MS = '700'
  const finished = run(10)
  await sleep(200)
  const last = lastOutputAt()
  assert.equal(readStall(dir, last + 10 * 60_000 - 60_000), null, 'на минуту меньше порога')
  assert.equal(readStall(dir, last + 10 * 60_000 - 1000), null, 'за секунду до порога')
  const report = readStall(dir, last + 10 * 60_000 + 10_000)
  assert.ok(report, 'через 10 секунд после порога сообщение есть')
  assert.deepEqual([report.stall.silentMin, report.stall.thresholdMin, report.stall.pid], [10, 10, process.pid])
  assert.equal(typeof report.stall.agentPid, 'number')
  assert.equal(report.instruction, stallInstruction(10))
  await finished
})

test('U18: байты чаще порога — stall не появляется, сколько бы процесс ни работал', async () => {
  process.env.FAKE_MODE = 'chatty'
  process.env.FAKE_SLEEP_MS = '5000'
  process.env.FAKE_TICK_MS = '80'
  process.env.SIDECAR_TEST_STALL_MINUTE_MS = '500'
  const finished = run()
  const initial = lastOutputAt()
  let latest = initial
  const deadline = Date.now() + 4000
  while (latest - initial < 500 && Date.now() < deadline) {
    await sleep(50)
    latest = lastOutputAt()
  }
  assert.ok(latest - initial >= 500, 'время последних байтов обновляется дольше порога простоя')
  assert.equal(readStall(dir, latest + 250), null, 'после недавнего вывода простоя нет')
  await finished
})

test('U19: пишет только в stderr — это молчание', async () => {
  process.env.FAKE_MODE = 'stderr-only'
  process.env.FAKE_SLEEP_MS = '1000'
  process.env.FAKE_TICK_MS = '40'
  process.env.SIDECAR_TEST_STALL_MINUTE_MS = '300'
  const finished = run()
  await sleep(650)
  assert.ok(readStall(dir), 'тишина в stdout дошла до порога, повторы stderr её не скрывают')
  await finished
})

test('U20: частичная строка без перевода строки считается выводом', async () => {
  process.env.FAKE_MODE = 'partial'
  process.env.FAKE_SLEEP_MS = '1200'
  process.env.FAKE_TICK_MS = '80'
  process.env.SIDECAR_TEST_STALL_MINUTE_MS = '500'
  const finished = run()
  await sleep(900)
  assert.equal(readStall(dir), null, 'последнее завершённое событие было давно, но байты идут')
  await finished
})

test('U25: после завершения процесса stall нет и файл активности убран', async () => {
  process.env.FAKE_MODE = 'silent'
  process.env.FAKE_SLEEP_MS = '300'
  const finished = run()
  await sleep(150)
  assert.equal(existsSync(activityFile()), true, 'пока процесс жив, файл есть')
  await finished
  assert.equal(existsSync(activityFile()), false)
  assert.equal(readStall(dir, Date.now() + 3_600_000), null)
})
