import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getBackend, backendAvailable } from '../src/adapters/index.mts'
import { tmp } from './helpers.mts'

const dir = tmp()
const paths = { prompt: join(dir, 'p.md'), report: join(dir, 'r.md'), stdout: join(dir, 's.jsonl'), settings: join(dir, 'settings.json') }
const run = { prompt: 'PROMPT', session: null, mode: 'read', model: 'm1', effort: 'medium', cwd: '/repo', paths, extra: {} } as const

test('codex: fresh read — exec -C <cwd> -s read-only --json --output-last-message -m/effort', () => {
  assert.deepEqual(getBackend('codex').runSpec({ ...run }), [
    'exec', '-C', '/repo', '-s', 'read-only', '--json', '--output-last-message', paths.report,
    '-m', 'm1', '-c', 'model_reasoning_effort=medium', 'PROMPT'])
})
test('codex: write — workspace-write', () => {
  const argv = getBackend('codex').runSpec({ ...run, mode: 'write' })
  assert.equal(argv[argv.indexOf('-s') + 1], 'workspace-write')
})
test('codex: resume — без -C/-s; overrides первее -m', () => {
  const argv = getBackend('codex').runSpec({ ...run, session: 'u-1', extra: { overrides: ['model_providers.x.base_url="z"'] } })
  assert.deepEqual(argv.slice(0, 6), ['exec', 'resume', 'u-1', '--json', '--output-last-message', paths.report])
  assert.deepEqual(argv.slice(6, 12), ['-c', 'model_providers.x.base_url="z"', '-m', 'm1', '-c', 'model_reasoning_effort=medium'])
})
test('codex prepare: inline provider → overrides с id aidk-<profile>; envKey без значения — ошибка', () => {
  const b = getBackend('codex')
  process.env.SIDECAR_TEST_KEY = 'secret'
  const prepared = b.prepare!({ provider: { baseUrl: 'https://h/v1', envKey: 'SIDECAR_TEST_KEY' } }, 'local')
  const overrides = prepared.overrides as string[]
  assert.ok(overrides.includes('model_providers.aidk-local.base_url="https://h/v1"'))
  assert.ok(overrides.includes('model_providers.aidk-local.env_key="SIDECAR_TEST_KEY"'))
  assert.ok(overrides.includes('model_providers.aidk-local.wire_api="responses"'))
  assert.ok(overrides.includes('model_provider="aidk-local"'))
  delete process.env.SIDECAR_TEST_KEY
  assert.throws(() => b.prepare!({ provider: { baseUrl: 'https://h/v1', envKey: 'SIDECAR_TEST_KEY' } }, 'local'), /SIDECAR_TEST_KEY/)
})
test('claude read: settings-файл фиксирует allow Read/Grep/Glob и deny мутаций; argv с --settings', () => {
  const b = getBackend('claude')
  const argv = b.runSpec({ ...run })
  assert.equal(argv[0], '-p')
  assert.equal(argv[argv.indexOf('--settings') + 1], paths.settings)
  const s = JSON.parse(readFileSync(paths.settings, 'utf8'))
  assert.deepEqual(s.permissions.allow, ['Read', 'Grep', 'Glob'])
  assert.ok(s.permissions.deny.includes('Edit') && s.permissions.deny.includes('Bash'))
  assert.equal(argv.at(-1), 'PROMPT')
  assert.ok(!argv.includes('--resume'))
})
test('claude write+resume: acceptEdits, deny git-мутаций, --model/--resume пробрасываются; session/usage из result', () => {
  const b = getBackend('claude')
  const argv = b.runSpec({ ...run, mode: 'write', session: 'sess-uuid' })
  assert.ok(argv.includes('--resume') && argv[argv.indexOf('--resume') + 1] === 'sess-uuid')
  const s = JSON.parse(readFileSync(paths.settings, 'utf8'))
  assert.equal(s.permissions.defaultMode, 'acceptEdits')
  assert.ok(s.permissions.deny.includes('Bash(git commit:*)') && s.permissions.deny.includes('Bash(git push:*)'))
  assert.equal(b.session('{"type":"result","result":"ok","session_id":"5e23134d-fa19-4711-b4c7-5a3ba5b45865"}'), '5e23134d-fa19-4711-b4c7-5a3ba5b45865')
  assert.deepEqual(b.usage('{"type":"result","usage":{"input_tokens":3,"cache_read_input_tokens":7,"output_tokens":2}}'), { calls: 1, input: 10, cachedInput: 7, output: 2 })
})
test('opencode: run --format json; ses_* id; usage step_finish; write adds --auto', () => {
  const b = getBackend('opencode')
  assert.deepEqual(b.runSpec({ ...run, session: 'ses_x', mode: 'write', model: 'p/m#v' }).slice(0, 9), ['run', '--format', 'json', '--session', 'ses_x', '--model', 'p/m#v', '--standalone', '--auto'])
  assert.equal(b.session('{"type":"step_start","sessionID":"ses_abc","part":{}}'), 'ses_abc')
  assert.equal(b.session('{"type":"text","sessionID":"nope","part":{}}'), null)
  assert.deepEqual(b.usage('{"type":"step_finish","part":{"tokens":{"input":10,"output":2,"cache":{"read":5}}}}'), { calls: 1, input: 15, cachedInput: 5, output: 2 })
})
test('opencode: effort уходит вариантом модели; явный #вариант и пустой effort не трогаем', () => {
  const b = getBackend('opencode')
  const model = (r: object) => { const a = b.runSpec({ ...run, ...r } as any); return a[a.indexOf('--model') + 1] }
  assert.equal(model({ model: 'p/m', effort: 'high' }), 'p/m#high')
  assert.equal(model({ model: 'p/m#max', effort: 'high' }), 'p/m#max')
  assert.equal(model({ model: 'p/m', effort: '' }), 'p/m')
  assert.ok(!b.runSpec({ ...run, model: null, effort: 'high' } as any).includes('--model'))
})
test('opencode read: --standalone и белый список permissions в env, без --auto; write: --standalone, --auto и пустой env', () => {
  const b = getBackend('opencode')
  const argv = b.runSpec({ ...run, mode: 'read' })
  assert.ok(argv.includes('--standalone') && !argv.includes('--auto'))
  const rules = JSON.parse(b.env!({ ...run, mode: 'read' }).OPENCODE_CONFIG_CONTENT).permissions
  assert.deepEqual(rules[0], { action: '*', resource: '*', effect: 'deny' })
  assert.deepEqual(rules.slice(1).map((r: any) => r.action), ['read', 'glob', 'grep', 'external_directory'])
  assert.ok(rules.slice(1).every((r: any) => r.effect === 'allow'))
  assert.deepEqual(b.env!({ ...run, mode: 'write' }), {})
  const write = b.runSpec({ ...run, mode: 'write' })
  assert.ok(write.includes('--standalone') && write.includes('--auto'))
})
test('backendAvailable: env-override указывает на несуществующий путь — false', () => {
  process.env.SIDECAR_BIN_CLAUDE = join(dir, 'definitely-missing')
  assert.equal(backendAvailable('claude'), false)
  process.env.SIDECAR_BIN_CLAUDE = process.execPath
  assert.equal(backendAvailable('claude'), true)
  delete process.env.SIDECAR_BIN_CLAUDE
})

// --- finalize (пишем stdout-лог, ожидаем report + текст/session) ---
test('codex finalize: текст из report-файла + captured session', () => {
  const b = getBackend('codex')
  writeFileSync(paths.report, 'VERDICT: NO_MAJOR_ISSUES\n')
  const r = b.finalize({ ...run }, 'uuid-1')
  assert.equal(r.text, 'VERDICT: NO_MAJOR_ISSUES\n')
  assert.equal(r.session, 'uuid-1')
})
test('claude finalize: парсит весь stdout (pretty JSON), пишет report; is_error → бросает', () => {
  const b = getBackend('claude')
  writeFileSync(paths.stdout, JSON.stringify({ type: 'result', result: 'Отчёт готов', session_id: 'sid-1', usage: { input_tokens: 1, output_tokens: 1 } }, null, 2))
  const r = b.finalize({ ...run }, null)
  assert.equal(r.text, 'Отчёт готов')
  assert.equal(r.session, 'sid-1')
  assert.equal(readFileSync(paths.report, 'utf8'), 'Отчёт готов')
  // non-zero exit может нести валидный JSON с is_error/api_error_status — finalize обязан это читать;
  // кинутая ошибка несёт capturedSessionId (session_id из JSON, иначе аргумент capturedSession),
  // чтобы упавший прогон оставался возобновляемым.
  writeFileSync(paths.stdout, JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, api_error_status: 429, result: 'rate limited', session_id: 'sid-2' }))
  let err: any
  try { b.finalize({ ...run }, 'fallback-sess') } catch (e) { err = e }
  assert.ok(/claude sidecar failed/.test(err?.message ?? ''), 'finalize бросает на is_error')
  assert.equal(err.capturedSessionId, 'sid-2')
  // JSON без session_id → ошибка несёт аргумент capturedSession
  writeFileSync(paths.stdout, JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom' }))
  let err2: any
  try { b.finalize({ ...run }, 'arg-sess') } catch (e) { err2 = e }
  assert.ok(/claude sidecar failed/.test(err2?.message ?? ''))
  assert.equal(err2.capturedSessionId, 'arg-sess')
})
test('opencode finalize: последний text-ивент → report; error-ивент → бросает', () => {
  const b = getBackend('opencode')
  writeFileSync(paths.stdout, [
    '{"type":"step_start","sessionID":"ses_1","part":{}}',
    '{"type":"text","sessionID":"ses_1","part":{"text":"первый"}}',
    '{"type":"text","sessionID":"ses_1","part":{"text":"финальный отчёт"}}',
    '{"type":"step_finish","sessionID":"ses_1","part":{"tokens":{"input":1}}}',
  ].join('\n'))
  const r = b.finalize({ ...run }, null)
  assert.equal(r.text, 'финальный отчёт')
  assert.equal(r.session, 'ses_1')
  assert.equal(readFileSync(paths.report, 'utf8'), 'финальный отчёт')
  writeFileSync(paths.stdout, '{"type":"text","sessionID":"ses_1","part":{"text":""}}')
  assert.throws(() => b.finalize({ ...run }, 'ses_1'), /opencode run не вернул текст ответа/)
})
test('backendAvailable codex: env-override на существующий бин → true', () => {
  process.env.SIDECAR_BIN_CODEX = join(dir, 'definitely-missing')
  assert.equal(backendAvailable('codex'), false)
  process.env.SIDECAR_BIN_CODEX = process.execPath
  assert.equal(backendAvailable('codex'), true)
  delete process.env.SIDECAR_BIN_CODEX
})
