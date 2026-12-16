import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { waitReview, waitTimeoutMs } from '../src/review/background.mts'
import { tmp } from './helpers.mts'

const ID = '22222222-2222-2222-2222-222222222222'
const MIN = 60_000
const VERDICT = { verdict: 'NO_MAJOR_ISSUES', iter: 1 }
const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' })
after(() => sleeper.kill())

function job(t: { after: (fn: () => void) => void }, pid: number = sleeper.pid!) {
  const dir = tmp('sidecar-wait-forever')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'active-job.json'), JSON.stringify({ id: ID, hash: 'h', pid }))
  const silent = (ms: number) => writeFileSync(join(dir, 'activity.json'), JSON.stringify({ lastOutputAt: Date.now() - ms, stallMin: 10, pid: sleeper.pid, agentPid: sleeper.pid }))
  const finish = () => writeFileSync(join(dir, `job-${ID}-result.json`), JSON.stringify(VERDICT))
  return { dir, silent, finish }
}

// Управляемые часы: каждая пауза продвигает время и считается порцией; обработчик получает номер порции.
function clock(onSlice: (count: number) => void = () => {}) {
  let time = Date.now()
  const counter = { slices: 0 }
  return { counter, hooks: { now: () => time, delay: async (ms: number) => { counter.slices += 1; time += ms; onSlice(counter.slices) } } }
}

test('B1 U11: без таймаута команда ждёт результат через 50 порций', async t => {
  assert.equal(waitTimeoutMs(undefined), Infinity)
  assert.equal(waitTimeoutMs('0'), 0)
  assert.equal(waitTimeoutMs('0.5'), 30_000)
  assert.throws(() => waitTimeoutMs('-1'), /non-negative/)

  const { dir, finish } = job(t)
  const fake = clock(count => { if (count === 50) finish() })

  const result = await waitReview(dir, waitTimeoutMs(undefined), undefined, fake.hooks)

  assert.equal(result.verdict, 'NO_MAJOR_ISSUES')
  assert.equal(fake.counter.slices, 50)
})

test('B1 U12: явный таймаут возвращает pending', async t => {
  const { dir } = job(t)

  assert.deepEqual(await waitReview(dir, 1000, undefined, clock().hooks), { result: 'pending', id: ID })
})

test('B1 U13: ошибки задания возвращаются как раньше', async t => {
  const empty = tmp('sidecar-wait-empty')
  t.after(() => rmSync(empty, { recursive: true, force: true }))
  await assert.rejects(waitReview(empty, 0), /review job not found/)

  const exited = job(t, 2_000_000_000)
  await assert.rejects(waitReview(exited.dir, 0), /exited without a result/)

  const failed = job(t)
  writeFileSync(join(failed.dir, `job-${ID}-result.json`), JSON.stringify({ error: 'boom' }))
  await assert.rejects(waitReview(failed.dir, 0), /boom/)
})

test('B1 U14: одно сообщение о простое, при непрерывной тишине 50 порций нового нет', async t => {
  const { dir, silent, finish } = job(t)
  silent(20 * MIN)

  const first = await waitReview(dir, Infinity, undefined, clock().hooks)
  assert.equal(first.result, 'pending')
  assert.ok(first.stall)

  const fake = clock(count => { if (count === 50) finish() })
  const second = await waitReview(dir, Infinity, undefined, fake.hooks)

  assert.equal(second.verdict, 'NO_MAJOR_ISSUES')
  assert.equal(fake.counter.slices, 50)
})

test('B1 U15: после возобновления вывода и нового молчания приходит новое сообщение', async t => {
  const { dir, silent } = job(t)
  silent(20 * MIN)
  const first = await waitReview(dir, Infinity, undefined, clock().hooks)

  silent(15 * MIN)
  const second = await waitReview(dir, Infinity, undefined, clock().hooks)

  assert.equal(second.result, 'pending')
  assert.notEqual(second.stall.lastOutputAt, first.stall.lastOutputAt)
})
