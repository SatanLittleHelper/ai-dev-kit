import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadWorklogConfig } from '../src/worklog/config.mts'
import { planWorklog } from '../src/worklog/entries.mts'
import { CliError } from '../src/errors.mts'

const iso = (day: number, hour: number, minute = 0): string => new Date(2026, 11, day, hour, minute).toISOString()
const { calendar } = loadWorklogConfig({ jira: { worklog: { enabled: true } } })
const timeline = {
  key: 'ABC-1',
  open: [],
  pulls: [{ number: 3, createdAt: iso(24, 10), mergedAt: iso(24, 17), events: [iso(24, 12), iso(24, 13)] }],
}

test('три записи: разработка, разбор, ожидание без разбора', () => {
  const plan = planWorklog({ timeline, existing: [], calendar, overrides: { development: 330 } })
  assert.deepEqual(plan.entries.map(entry => [entry.part, entry.minutes, entry.comment]), [
    ['development', 330, 'kit: ABC-1, разработка'],
    ['rework', 60, 'kit: ABC-1, разбор замечаний, PR #3'],
    ['waiting', 360, 'kit: ABC-1, ожидание ревью, PR #3'],
  ])
})

test('записанное не повторяется, без часов разработки она в missing', () => {
  const done = planWorklog({ timeline, existing: ['kit: ABC-1, разбор замечаний, PR #3'], calendar, overrides: {} })
  assert.deepEqual(done.recorded, ['rework'])
  assert.deepEqual(done.missing, ['development'])
  assert.deepEqual(done.entries.map(entry => entry.part), ['waiting'])
  // Ожидание всё равно считается без времени разбора замечаний.
  assert.equal(done.entries[0].minutes, 360)
})

test('правка цифр и нулевые части', () => {
  const plan = planWorklog({ timeline, existing: [], calendar, overrides: { development: 0, waiting: 120 } })
  assert.deepEqual(plan.entries.map(entry => [entry.part, entry.minutes]), [['rework', 60], ['waiting', 120]])
})

test('настройки: по умолчанию выключено, неверные часы — ошибка', () => {
  assert.equal(loadWorklogConfig({}).enabled, false)
  assert.deepEqual([calendar.from, calendar.to], [600, 1140])
  assert.throws(() => loadWorklogConfig({ jira: { worklog: { workHours: '10-19' } } }), CliError)
})
