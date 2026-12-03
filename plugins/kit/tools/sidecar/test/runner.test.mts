import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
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

test('нет бина — ошибка сразу, без spawn, с hint установки', async () => {
  process.env.SIDECAR_BIN_CLAUDE = join(dir, 'nope')
  await assert.rejects(
    () => runBackend({ ...base, backendId: 'claude' }),
    (e: SidecarError) => (e.hint ?? '').includes('Claude Code'),
  )
})

test('timeout — exitCode 124 с захваченной сессией', async () => {
  process.env.SIDECAR_BIN_OPENCODE = fake('opencode', `console.log(JSON.stringify({type:'step_start',sessionID:'ses_slow'}))\nsetTimeout(()=>{}, 5000)`)
  await assert.rejects(
    () => runBackend({ ...base, backendId: 'opencode', timeoutMs: 300 }),
    (e: SidecarError) => e.exitCode === 124 && e.capturedSessionId === 'ses_slow',
  )
})

test('ненулевой выход claude с is_error → hint лимита из authHint', async () => {
  process.env.SIDECAR_BIN_CLAUDE = fake('claude', `console.log(JSON.stringify({type:'result',is_error:true,terminal_reason:'api_error',result:"You've hit your weekly limit",session_id:'11111111-1111-1111-1111-111111111111',api_error_status:429}))\nprocess.exit(1)`)
  await assert.rejects(
    () => runBackend({ ...base, backendId: 'claude' }),
    (e: SidecarError) => (e.hint ?? '').includes('usage limit'),
  )
})
