import assert from 'node:assert/strict'
import { test } from 'node:test'
import { minutesOf, segments, subtract, union, workingMinutes } from '../src/worklog/time.mts'
import type { Span } from '../src/worklog/time.mts'

const at = (day: number, hour: number, minute = 0): number => new Date(2026, 11, day, hour, minute).getTime()
const iso = (day: number, hour: number, minute = 0): string => new Date(at(day, hour, minute)).toISOString()
const calendar = { from: 600, to: 1140, nonWorkingDays: new Set<string>() }

test('выходные и ночь не считаются: пт 18:00 — пн 11:00 это 2 часа', () => {
  assert.equal(workingMinutes([[at(25, 18), at(28, 11)]], calendar), 120)
})

test('за день не больше 8 часов', () => {
  assert.equal(workingMinutes([[at(24, 0), at(24, 23)]], calendar), 480)
})

test('нерабочий день из конфига пропускается', () => {
  assert.equal(workingMinutes([[at(24, 0), at(24, 23)]], calendar), 480)
  assert.equal(workingMinutes([[at(24, 0), at(24, 23)]], { ...calendar, nonWorkingDays: new Set(['2026-12-24']) }), 0)
})

test('отметки с паузой до часа складываются, одиночная даёт ноль', () => {
  assert.equal(minutesOf(segments([iso(24, 12, 40), iso(24, 12), iso(24, 15)])), 40)
})

test('пересечения считаются один раз и вычитаются', () => {
  const spans = union([[at(24, 10), at(24, 14)], [at(24, 12), at(24, 16)]] as Span[])
  assert.deepEqual(spans, [[at(24, 10), at(24, 16)]])
  assert.equal(minutesOf(subtract(spans, [[at(24, 11), at(24, 12)]])), 300)
})
