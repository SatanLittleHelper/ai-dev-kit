import { test } from 'node:test'
import assert from 'node:assert/strict'
import { run } from '../cli/run.mts'
import { initTestRepository, tempRoot } from './support.mts'
import { stubRunners } from './runners-support.mts'
import type { Runners } from '../src/runners.mts'

function flow(root: string, runners: Runners, ...args: string[]): { code: number; json: { result: string; main?: unknown } } {
  let out = ''
  const code = run(args, { cwd: root, out: text => { out += text }, runners, now: () => new Date(2026, 10, 23) })
  return { code, json: JSON.parse(out) }
}

// Контракт: flow usage --session-log прокидывает main из runners.review.sessionUsage()
// (сайдкар-тул `review session-usage` кладёт { totals, accountLimit } в main, раннёр оборачивает { main }, CLI читает ?.main).
// Пути к раннёрам нет (SIDECAR — константа модуля), поэтому инъекцией io.runners проверяем ту же форму main на выходе CLI.
test('U40: flow usage --session-log возвращает main той же формы, что отдаёт сайдкар, а не null', () => {
  const root = tempRoot()
  initTestRepository(root)

  const main = {
    totals: { calls: 4, input: 1200, cachedInput: 300, output: 800, uncachedInput: 900 },
    accountLimit: { first: { used: 10, resetsAt: '2026-12-01T00:00:00Z' }, last: { used: 40, resetsAt: '2026-12-08T00:00:00Z' } },
  }
  const { runners } = stubRunners({ sessionUsage: { main } })

  flow(root, runners, 'start', 'A2', '--no-tracker')
  const response = flow(root, runners, 'usage', '--session-log', '/tmp/claude-session.jsonl')

  assert.equal(response.code, 0)
  assert.equal(response.json.result, 'ok')
  assert.notEqual(response.json.main, null, 'main не должен быть null, когда сайдкар вернул usage')
  assert.deepEqual(response.json.main, main)

  const mainOut = response.json.main as { totals?: unknown; accountLimit?: unknown }
  assert.ok(mainOut.totals, 'у main есть поле totals')
  assert.ok(mainOut.accountLimit, 'у main есть поле accountLimit')
})

test('U41: flow usage без --session-log оставляет main null', () => {
  const root = tempRoot()
  initTestRepository(root)
  const { runners } = stubRunners({ sessionUsage: { main: { totals: {}, accountLimit: null } } })

  flow(root, runners, 'start', 'A2', '--no-tracker')
  const response = flow(root, runners, 'usage')

  assert.equal(response.code, 0)
  assert.equal(response.json.main, null)
})
