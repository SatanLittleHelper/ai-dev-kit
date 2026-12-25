import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { keyFromText, readActivity, recordMark } from '../../shared/activity.mts'

const at = (time: string) => new Date(`2026-12-24T${time}:00Z`)
const env = { CLAUDE_CODE_SESSION_ID: 's1' }
const home = () => mkdtempSync(join(tmpdir(), 'act-'))
const minutes = (spans: [number, number][]) => spans.reduce((sum, [from, to]) => sum + (to - from) / 60_000, 0)
const log = (dir: string, times: string[]) => {
  mkdirSync(join(dir, '.claude/projects/p'), { recursive: true })
  writeFileSync(join(dir, '.claude/projects/p/s1.jsonl'), times.map(time => JSON.stringify({ timestamp: at(time).toISOString() })).join('\n'))
}

test('пауза длиннее 15 минут не считается', () => {
  const dir = home()
  log(dir, ['10:00', '10:10', '11:10', '11:12'])
  recordMark({ env, home: dir, key: 'ABC-1', now: at('11:12') })
  assert.equal(minutes(readActivity(dir, 'ABC-1').spans), 12)
})

test('смена задачи режет интервал по метке', () => {
  const dir = home()
  recordMark({ env, home: dir, key: 'ABC-1', now: at('10:00') })
  recordMark({ env, home: dir, key: 'ABC-2', now: at('10:05') })
  log(dir, ['10:10'])
  recordMark({ env, home: dir, key: 'ABC-2', now: at('10:10') })
  assert.equal(minutes(readActivity(dir, 'ABC-1').spans), 5)
  assert.equal(minutes(readActivity(dir, 'ABC-2').spans), 5)
})

test('пропавший после метки журнал не меняет время, битая строка помечается', () => {
  const dir = home()
  log(dir, ['10:00', '10:10'])
  recordMark({ env, home: dir, key: 'ABC-1', now: at('10:10') })
  rmSync(join(dir, '.claude'), { recursive: true })
  assert.equal(minutes(readActivity(dir, 'ABC-1').spans), 10)
  appendFileSync(join(dir, '.config/ai-dev-kit/activity/claude-s1.jsonl'), '{"at":')
  recordMark({ env, home: dir, key: 'ABC-2', now: at('10:20') })
  assert.equal(readActivity(dir, 'ABC-1').broken, true)
  assert.ok(readActivity(dir, 'ABC-2').firstMark)
})

test('параллельные записи читаются все', async () => {
  const dir = home()
  const module = new URL('../../shared/activity.mts', import.meta.url).href
  await Promise.all([1, 2, 3, 4, 5].map(n => promisify(execFile)(process.execPath, ['-e',
    `import('${module}').then(m => m.recordMark({ env: { CLAUDE_CODE_SESSION_ID: 's1' }, home: '${dir}', key: 'ABC-${n}', now: new Date() }))`])))
  for (const n of [1, 2, 3, 4, 5]) assert.ok(readActivity(dir, `ABC-${n}`).firstMark)
  assert.equal(readActivity(dir, 'ABC-1').broken, false)
})

test('нечитаемый файл хранилища помечается', () => {
  const dir = home()
  mkdirSync(join(dir, '.config/ai-dev-kit/activity/claude-s2.jsonl'), { recursive: true })
  assert.equal(readActivity(dir, 'ABC-1').broken, true)
})

test('без сессии метки нет, сбой записи молчит, ключ из ветки', () => {
  const dir = home()
  recordMark({ env: {}, home: dir, key: 'ABC-1', now: at('10:00') })
  assert.deepEqual(readActivity(dir, 'ABC-1').spans, [])
  writeFileSync(join(dir, '.config'), 'файл вместо каталога')
  assert.doesNotThrow(() => recordMark({ env, home: dir, key: 'ABC-1', now: at('10:00') }))
  assert.equal(keyFromText('ABC-12-fix'), 'ABC-12')
})

test('пауза ровно 15 минут считается, 16 — нет', () => {
  const dir = home()
  log(dir, ['10:00', '10:15', '10:31'])
  recordMark({ env, home: dir, key: 'ABC-1', now: at('10:00') })
  assert.equal(minutes(readActivity(dir, 'ABC-1').spans), 15)
})

test('точки до первой метки относятся к ней, при одном времени действует последняя', () => {
  const dir = home()
  log(dir, ['09:50', '10:00', '10:10'])
  recordMark({ env, home: dir, key: 'ABC-1', now: at('10:00') })
  recordMark({ env, home: dir, key: 'ABC-2', now: at('10:00') })
  assert.equal(minutes(readActivity(dir, 'ABC-2').spans), 10)
  assert.equal(minutes(readActivity(dir, 'ABC-1').spans), 10)
})

test('следующая метка дособирает времена, тексты не сохраняются', () => {
  const dir = home()
  mkdirSync(join(dir, '.claude/projects/p'), { recursive: true })
  const file = join(dir, '.claude/projects/p/s1.jsonl')
  writeFileSync(file, `${JSON.stringify({ timestamp: at('10:00').toISOString(), text: 'секрет' })}\n`)
  recordMark({ env, home: dir, key: 'ABC-1', now: at('10:00') })
  appendFileSync(file, `${JSON.stringify({ timestamp: at('10:10').toISOString() })}\n`)
  recordMark({ env, home: dir, key: 'ABC-1', now: at('10:10') })
  rmSync(file)
  assert.equal(minutes(readActivity(dir, 'ABC-1').spans), 10)
  assert.equal(readFileSync(join(dir, '.config/ai-dev-kit/activity/claude-s1.jsonl'), 'utf8').includes('секрет'), false)
})

test('сессия без источников помечается непрочитанной', () => {
  const dir = home()
  recordMark({ env, home: dir, key: 'ABC-1', now: at('10:00') })
  assert.equal(readActivity(dir, 'ABC-1').unread, true)
})
