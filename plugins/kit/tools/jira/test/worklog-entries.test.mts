import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadWorklogConfig } from '../src/worklog/config.mts'
import { planWorklog } from '../src/worklog/entries.mts'
import { CliError } from '../src/errors.mts'

const iso = (hour: number, minute = 0): string => new Date(2026, 11, 24, hour, minute).toISOString()
const ms = (hour: number, minute = 0): number => Date.parse(iso(hour, minute))
// Календарь и пояс заданы явно: ожидание ревью зависит от рабочих часов.
process.env.TZ = 'Europe/Moscow'
const { calendar } = loadWorklogConfig({ jira: { worklog: { enabled: true, workHours: '10:00-19:00' } } })
const commits = [{ sha: 'a', date: iso(10) }, { sha: 'b', date: iso(11) }, { sha: 'c', date: iso(16) }]
const timeline = { key: 'ABC-1', open: [], pulls: [{ number: 3, createdAt: iso(12), mergedAt: iso(17), events: [], commits }] }
const activity = { spans: [[ms(10), ms(11)], [ms(12, 10), ms(12, 20)]] as [number, number][], firstMark: ms(10), unread: false, broken: false }
const none = { spans: [], unread: false, broken: false }
const plan = (over = {}) => planWorklog({ timeline, activity, existing: [], calendar, overrides: {}, ...over })
const minutesByPart = (result: ReturnType<typeof plan>) => Object.fromEntries(result.entries.map(entry => [entry.part, entry.minutes]))

test('вне PR разработка, при открытом PR разбор', () => {
  const result = plan()
  assert.equal(minutesByPart(result).development, 60)
  assert.equal(minutesByPart(result).rework, 10)
  assert.match(result.entries[0].comment, /^kit: ABC-1, разработка, до 2026-/)
})

test('после записи без новой работы ничего не предлагается', () => {
  const written = plan({ overrides: { development: 40 } }).entries.map(entry => entry.comment)
  assert.match(written[0], /, до /)
  assert.deepEqual(plan({ existing: written }).entries, [])
})

test('без меток берётся оценка по коммитам с предупреждением', () => {
  const result = plan({ activity: none })
  assert.equal(result.estimate, 120)
  assert.equal(minutesByPart(result).development, 120)
  assert.equal(result.sources.development, 'оценка')
  assert.ok(result.warnings.length > 0)
})

test('дубли коммитов считаются один раз, без коммитов нет данных', () => {
  const pull = timeline.pulls[0]
  const twice = { ...timeline, pulls: [pull, { ...pull, number: 4 }] }
  assert.equal(plan({ timeline: twice, activity: none }).estimate, 120)

  const unknown = plan({ timeline: { ...timeline, pulls: [{ ...pull, commits: null }] }, activity: none })
  assert.equal(unknown.estimate, null)
  assert.deepEqual(unknown.missing, ['development'])
  assert.equal(plan({ timeline: { ...timeline, pulls: [{ ...pull, commits: [] }] }, activity: none }).estimate, null)
})

test('ручное значение важнее посчитанного', () => {
  const result = plan({ overrides: { development: 90 } })
  assert.equal(minutesByPart(result).development, 90)
  assert.equal(result.estimate, 120)
})

test('после следующего PR берётся только новая работа', () => {
  const written = plan().entries.map(entry => entry.comment)
  const next = { number: 4, createdAt: iso(19), mergedAt: iso(20), events: [], commits: [] }
  const spans = [...activity.spans, [ms(18), ms(18, 20)]] as [number, number][]
  const result = plan({ timeline: { ...timeline, pulls: [...timeline.pulls, next] }, activity: { ...activity, spans }, existing: written })
  assert.equal(minutesByPart(result).development, 20)
  assert.equal(minutesByPart(result).rework, undefined)
})

test('после прерванной записи дописываются только недостающие части', () => {
  const [first] = plan().entries
  assert.deepEqual(plan({ existing: [first.comment] }).entries.map(entry => entry.part), ['rework', 'waiting'])
})

const nextPull = { number: 4, createdAt: iso(19), mergedAt: iso(20), events: [iso(19), iso(19, 30)], commits: [] }
const withNext = { timeline: { ...timeline, pulls: [{ ...timeline.pulls[0], events: [iso(12, 30), iso(13)] }, nextPull] }, activity: { ...activity, spans: [...activity.spans, [ms(18), ms(18, 20)]] as [number, number][] } }

test('события ревью до границы повторно не списываются', () => {
  const first = plan({ timeline: { ...timeline, pulls: [withNext.timeline.pulls[0]] } })
  assert.equal(minutesByPart(first).rework, 40)
  const result = plan({ ...withNext, existing: first.entries.map(entry => entry.comment) })
  assert.deepEqual(minutesByPart(result), { development: 20, rework: 30 })
})

test('интервал ревью через границу засчитывается только после неё', () => {
  const written = plan().entries.map(entry => entry.comment)
  // Граница 17:00 — слияние первого PR; segments склеивает 16:30 и 17:30 в один интервал.
  const overlapping = { number: 4, createdAt: iso(16), mergedAt: iso(20), events: [iso(16, 30), iso(17, 30)], commits: [] }
  const result = plan({ timeline: { ...timeline, pulls: [...timeline.pulls, overlapping] }, existing: written })
  assert.equal(minutesByPart(result).rework, 30)
})

test('частичная запись и следующий PR: записанная часть не повторяется, остальные считаются целиком', () => {
  const [development] = plan().entries
  const result = plan({ ...withNext, existing: [development.comment] })
  assert.equal(minutesByPart(result).development, 20)
  assert.equal(minutesByPart(result).rework, 70)
})

test('пересекающиеся интервалы сессий считаются один раз', () => {
  const spans = [[ms(10), ms(11)], [ms(10, 30), ms(11)]] as [number, number][]
  assert.equal(minutesByPart(plan({ activity: { ...activity, spans } })).development, 60)
})

test('разбор объединяет активность с событиями, ожидание его вычитает, два PR', () => {
  const pulls = [
    { ...timeline.pulls[0], events: [iso(12, 15), iso(12, 45)] },
    { number: 4, createdAt: iso(14), mergedAt: iso(18), events: [], commits: [] },
  ]
  const result = minutesByPart(plan({ timeline: { ...timeline, pulls } }))
  // Активность 12:10–12:20 и события 12:15–12:45 дают 12:10–12:45; открыто 12:00–18:00.
  assert.equal(result.rework, 35)
  assert.equal(result.waiting, 325)
})

test('каждое условие неполноты даёт своё предупреждение', () => {
  assert.deepEqual(plan().warnings, [])
  assert.deepEqual(plan({ activity: { ...activity, firstMark: ms(10, 1) } }).warnings, ['первая метка позже первого коммита'])
  assert.deepEqual(plan({ activity: { ...activity, unread: true } }).warnings, ['у сессии не прочитался ни один источник'])
  assert.deepEqual(plan({ activity: { ...activity, broken: true } }).warnings, ['в хранилище есть нечитаемые строки'])
  assert.equal(plan().estimate, 120)
  assert.ok(plan().note)
})

test('разрыв ровно 2 часа — одна группа коммитов', () => {
  const pull = { ...timeline.pulls[0], commits: [{ sha: 'a', date: iso(10) }, { sha: 'b', date: iso(12) }] }
  assert.equal(plan({ timeline: { ...timeline, pulls: [pull] } }).estimate, 150)
})

test('настройки: по умолчанию выключено, неверные часы — ошибка', () => {
  assert.equal(loadWorklogConfig({}).enabled, false)
  assert.deepEqual([calendar.from, calendar.to], [600, 1140])
  assert.throws(() => loadWorklogConfig({ jira: { worklog: { workHours: '10-19' } } }), CliError)
})
