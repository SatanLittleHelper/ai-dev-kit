import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { run } from '../cli/run.mts'
import { initTestRepository, tempRoot } from './support.mts'
import { stubRunners } from './runners-support.mts'
import { defaultRunners } from '../src/runners.mts'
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

// Интеграция контракта flow→sidecar (без моков): реальный дефолтный ранёр defaultRunners.review.sessionUsage
// спавнит настоящий `sidecar review session-usage --session-log=…`, оборачивает stdout в { main } (runners.mts),
// а CLI читает ?.main (run.mts:75). Раньше flow-тесты мокали runners, поэтому сам unwrap { main } ↔ ?.main
// и форма { totals, accountLimit } (контракт прежнего readSessionUsage из doc-review/background) не проверялись.
// RED: убрать обёртку { main } в sessionUsage → main станет null → тест падает.
test('U42: flow usage --session-log разворачивает main через реальный сайдкар-тул (не null, форма totals/accountLimit)', () => {
  const root = tempRoot()
  initTestRepository(root)

  // Фейковый codex-формат jsonl (event_msg / token_count) как в sidecar/test/review-background.test.mts:
  // кумулятивный total_token_usage + last_token_usage + rate_limits.primary (окно 300 мин для accountLimit).
  const event = (seconds: string, total: number, inTok: number, cached: number, outTok: number, usedPercent: number, resetsAt: string) =>
    JSON.stringify({
      timestamp: `2026-12-03T09:00:${seconds}Z`,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: { total_tokens: total },
          last_token_usage: { input_tokens: inTok, cached_input_tokens: cached, output_tokens: outTok },
        },
        rate_limits: { primary: { window_minutes: 300, used_percent: usedPercent, resets_at: resetsAt } },
      },
    })

  // Окно [09:00:00 … 09:00:05]; события: 2 считаемых (total растёт), 1 с plateau (не считает call, но даёт last-limit), 1 вне окна (игнор).
  const log = join(root, 'session.jsonl')
  writeFileSync(log, [
    event('01', 100, 100, 75, 5, 10, '2026-12-01T00:00:00Z'),
    event('02', 210, 110, 0, 10, 40, '2026-12-08T00:00:00Z'),
    event('03', 210, 110, 0, 10, 50, '2026-12-08T00:00:00Z'),
    event('10', 999, 1, 1, 1, 90, '2026-12-09T00:00:00Z'),
  ].join('\n') + '\n')

  flow(root, defaultRunners, 'start', 'A2', '--no-tracker')
  const response = flow(root, defaultRunners, 'usage', '--session-log', log, '--since', '2026-12-03T09:00:00Z', '--until', '2026-12-03T09:00:05Z')

  assert.equal(response.code, 0)
  assert.equal(response.json.result, 'ok')

  const main = response.json.main as { totals?: Record<string, number>; accountLimit?: { first?: unknown; last?: unknown } } | null
  assert.notEqual(main, null, 'main не null: обёртка { main } в sessionUsage и unwrap ?.main в CLI согласованы')
  assert.ok(main, 'main определён')

  assert.deepEqual(main.totals, { calls: 2, input: 210, cachedInput: 75, output: 15, uncachedInput: 135 },
    'totals формы { calls, input, cachedInput, output, uncachedInput }')
  assert.ok(main.accountLimit, 'accountLimit присутствует')
  assert.ok(main.accountLimit!.first, 'у accountLimit есть first (контракт прежнего readSessionUsage)')
  assert.ok(main.accountLimit!.last, 'у accountLimit есть last')
})
