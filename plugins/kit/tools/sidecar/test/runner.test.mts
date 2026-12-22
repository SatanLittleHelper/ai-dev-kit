import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runBackend } from '../src/runner.mts'
import { SidecarError } from '../src/common.mts'
import { tmp } from './helpers.mts'

const dir = tmp()
const paths = { prompt: join(dir, 'p.md'), report: join(dir, 'r.md'), stdout: join(dir, 's.jsonl'), settings: join(dir, 'settings.json') }
const base = { cwd: dir, timeoutMs: 60_000, session: null, mode: 'read' as const, model: null, effort: 'medium', extra: {}, paths, prompt: 'x' }

// fake-двойники: исполняемые node-скрипты, подсовываем через SIDECAR_BIN_*
const fake = (name: string, body: string) => {
  const file = join(dir, name)
  writeFileSync(file, `#!/usr/bin/env node\nimport { writeFileSync } from 'node:fs'\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}

test('codex-фейк: сессия из thread.started, report пишет CLI, usage пишется в jsonl', async () => {
  const report = join(dir, 'rep.md')
  const b = fake('codex', `
    const a = process.argv.slice(2)
    console.log(JSON.stringify({type:'thread.started', thread_id:'11111111-1111-1111-1111-111111111111'}))
    console.log(JSON.stringify({type:'turn.completed', usage:{input_tokens:10,cached_input_tokens:4,output_tokens:2}}))
    writeFileSync(a[a.indexOf('--output-last-message')+1], 'VERDICT: NO_MAJOR_ISSUES')
  `)
  process.env.SIDECAR_BIN_CODEX = b
  const out = await runBackend({ ...base, backendId: 'codex', paths: { ...paths, report }, jobId: 'j1', usageFile: join(dir, 'token-usage.jsonl') })
  assert.equal(out.session, '11111111-1111-1111-1111-111111111111')
  assert.equal(out.text, 'VERDICT: NO_MAJOR_ISSUES')
  assert.equal(out.reportPath, report)
  assert.match(readFileSync(join(dir, 'token-usage.jsonl'), 'utf8'), /"calls":1,"input":10/)
})

test('агент получает метку прогона сайдкара', async () => {
  delete process.env.AI_DEV_KIT_SIDECAR
  const report = join(dir, 'env.md')
  process.env.SIDECAR_BIN_CODEX = fake('codex-env', `
    const a = process.argv.slice(2)
    writeFileSync(a[a.indexOf('--output-last-message')+1], String(process.env.AI_DEV_KIT_SIDECAR))
  `)
  const out = await runBackend({ ...base, backendId: 'codex', paths: { ...paths, report } })
  assert.equal(out.text, '1')
})

test('нет бина — ошибка сразу, без spawn, с hint установки', async () => {
  process.env.SIDECAR_BIN_CLAUDE = join(dir, 'nope')
  await assert.rejects(
    () => runBackend({ ...base, backendId: 'claude' }),
    (e: SidecarError) => (e.hint ?? '').includes('Claude Code'),
  )
})

// Дедлайн килла: на медленном CI расширяется через SIDECAR_TEST_TIMEOUT_MS.
const timeoutMs = Number(process.env.SIDECAR_TEST_TIMEOUT_MS ?? 1500)

test('timeout — exitCode 124 с захваченной сессией', async () => {
  // Фейк поднимает флаг `ready` после session-строки: тест ждёт событие, а не гонит дедлайн вслепую.
  const ready = join(dir, 'opencode-ready')
  rmSync(ready, { force: true })
  process.env.SIDECAR_BIN_OPENCODE = fake('opencode', `console.log(JSON.stringify({type:'step_start',sessionID:'ses_slow'}))\nwriteFileSync(${JSON.stringify(ready)}, '')\nsetTimeout(()=>{}, 5000)`)
  const outcome = runBackend({ ...base, backendId: 'opencode', timeoutMs }).then(() => null, (error: unknown) => error)
  const startWait = Date.now()
  while (!existsSync(ready)) {
    if (Date.now() - startWait > timeoutMs - 200) throw new Error(`фейк не вывел session-строку за ${timeoutMs - 200}мс — увеличьте SIDECAR_TEST_TIMEOUT_MS`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const error = await outcome
  assert.ok(error instanceof SidecarError && error.exitCode === 124 && error.capturedSessionId === 'ses_slow', `ожидался SidecarError 124 с ses_slow, получено: ${String(error)}`)
})

test('ненулевой выход claude с is_error → hint лимита из authHint', async () => {
  process.env.SIDECAR_BIN_CLAUDE = fake('claude', `console.log(JSON.stringify({type:'result',is_error:true,terminal_reason:'api_error',result:"You've hit your weekly limit",session_id:'11111111-1111-1111-1111-111111111111',api_error_status:429}))\nprocess.exit(1)`)
  await assert.rejects(
    () => runBackend({ ...base, backendId: 'claude' }),
    (e: SidecarError) => (e.hint ?? '').includes('usage limit'),
  )
})

// #6: claude при лимитах пишет валидный result-JSON с is_error:true и выходит 0 — runner обязан
// дождаться flush paths.stdout (#1) и прогнать finalize: SidecarError с capturedSessionId и hint из authHint.
test('claude-фейк: exit=0 + is_error:true в stdout — finalize бросает SidecarError с session и hint', async () => {
  process.env.SIDECAR_BIN_CLAUDE = fake('claude-iserr', `console.log(JSON.stringify({type:'result',is_error:true,terminal_reason:'api_error',result:"weekly limit exceeded",session_id:'44444444-4444-4444-4444-444444444444',api_error_status:429}))`)
  await assert.rejects(
    () => runBackend({ ...base, backendId: 'claude', paths: { ...paths, report: join(dir, 'rep-iserr.md') } }),
    (e: SidecarError) =>
      (e.hint ?? '').includes('usage limit') && e.capturedSessionId === '44444444-4444-4444-4444-444444444444',
  )
})

// #1: большой stdout обязан быть полностью записан в файл ДО finalize (иначе последняя JSON-строка теряется).
test('claude-фейк: большой stdout дозаписан в paths.stdout до finalize', async () => {
  process.env.SIDECAR_BIN_CLAUDE = fake('claude-big', `console.log(JSON.stringify({type:'result',result:'x'.repeat(262144),session_id:'55555555-5555-5555-5555-555555555555'}))`)
  const report = join(dir, 'rep-big.md')
  const out = await runBackend({ ...base, backendId: 'claude', paths: { ...paths, report } })
  assert.equal(out.text.length, 262144)
  assert.equal(out.session, '55555555-5555-5555-5555-555555555555')
  assert.match(readFileSync(paths.stdout, 'utf8'), /55555555/)
})

// #5: classify non-zero выхода — по хвосту stderr; stdout в tail не подмешивается
// (остается вторым источником классификации в finalize-пути, здесь не срабатывает из-за приоритета stderr).
test('claude-фейк: non-zero — hint из stderr-хвоста, а не из смеси stdout+stderr', async () => {
  process.env.SIDECAR_BIN_CLAUDE = fake('claude-stderr', `console.log(JSON.stringify({type:'result',is_error:true,result:"weekly limit reached",session_id:'66666666-6666-6666-6666-666666666666',api_error_status:429}))\nprocess.stderr.write('HTTP 401 Unauthorized')\nprocess.exit(1)`)
  await assert.rejects(
    () => runBackend({ ...base, backendId: 'claude', paths: { ...paths, report: join(dir, 'rep-stderr.md') } }),
    (e: SidecarError) =>
      (e.hint ?? '').includes('пройти логин') && e.capturedSessionId === '66666666-6666-6666-6666-666666666666',
  )
})
