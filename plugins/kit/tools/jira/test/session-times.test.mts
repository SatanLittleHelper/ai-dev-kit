import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { sessionOf, sessionTimes } from '../../shared/session-times.mts'

const put = (home: string, path: string, lines: object[]) => {
  mkdirSync(join(home, path, '..'), { recursive: true })
  writeFileSync(join(home, path), lines.map(line => JSON.stringify(line)).join('\n'))
}

test('id сессии берётся из переменной агента', () => {
  assert.deepEqual(sessionOf({ CODEX_THREAD_ID: 't1' }), { agent: 'codex', id: 't1' })
  assert.equal(sessionOf({}), null)
})

test('claude: журнал, субагенты и история запросов без текстов', () => {
  const home = mkdtempSync(join(tmpdir(), 'times-'))
  put(home, '.claude/projects/p/s1.jsonl', [{ timestamp: '2026-12-24T10:00:00Z' }])
  put(home, '.claude/projects/p/s1/subagents/a.jsonl', [{ timestamp: '2026-12-24T10:05:00Z' }])
  put(home, '.claude/history.jsonl', [{ sessionId: 's1', timestamp: Date.parse('2026-12-24T09:55:00Z') }, { sessionId: 'x', timestamp: 1 }])
  const result = sessionTimes({ agent: 'claude', id: 's1' }, home)
  assert.equal(result.read, true)
  assert.deepEqual(result.times.map(time => new Date(time).toISOString().slice(11, 16)).sort(), ['09:55', '10:00', '10:05'])
})

test('codex: rollout и история в секундах', () => {
  const home = mkdtempSync(join(tmpdir(), 'times-'))
  put(home, '.codex/sessions/2026/12/24/rollout-x-t1.jsonl', [{ timestamp: '2026-12-24T10:00:00Z' }])
  put(home, '.codex/history.jsonl', [{ session_id: 't1', ts: Date.parse('2026-12-24T09:00:00Z') / 1000 }])
  assert.equal(sessionTimes({ agent: 'codex', id: 't1' }, home).times.length, 2)
})

test('opencode: времена из базы', () => {
  const home = mkdtempSync(join(tmpdir(), 'times-'))
  mkdirSync(join(home, '.local/share/opencode'), { recursive: true })
  const db = new DatabaseSync(join(home, '.local/share/opencode/opencode.db'))
  db.exec("create table session_message (session_id text, time_created integer); insert into session_message values ('o1', 1000), ('o2', 2000)")
  db.close()
  assert.deepEqual(sessionTimes({ agent: 'opencode', id: 'o1' }, home), { times: [1000], read: true })
})

test('нет ни одного источника', () => {
  assert.deepEqual(sessionTimes({ agent: 'codex', id: 'none' }, mkdtempSync(join(tmpdir(), 'times-'))), { times: [], read: false })
})

test('вложенный агент имеет приоритет над родительской сессией', () => {
  assert.deepEqual(sessionOf({ CLAUDE_CODE_SESSION_ID: 'c', CODEX_THREAD_ID: 't' }), { agent: 'codex', id: 't' })
  assert.deepEqual(sessionOf({ CLAUDE_CODE_SESSION_ID: 'c', CODEX_THREAD_ID: 't', OPENCODE_SESSION_ID: 'o' }), { agent: 'opencode', id: 'o' })
})
