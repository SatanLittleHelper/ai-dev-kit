import { stallThresholdMin } from '../src/stall.mts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { tmp } from './helpers.mts'

const cli = fileURLToPath(new URL('../src/implement/cli.mts', import.meta.url))

// Самодостаточный fake-codex: пишет message-файл (текст — из FAKE_MESSAGE_TEXT) в --output-last-message,
// печатает thread.started. Подсовываем через SIDECAR_BIN_CODEX (см. runner.test).
function fakeCodex(dir: string): string {
  const file = join(dir, 'fake-codex.mjs')
  writeFileSync(file, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
const a = process.argv.slice(2)
const out = a[a.indexOf('--output-last-message') + 1]
writeFileSync(out, process.env.FAKE_MESSAGE_TEXT || 'IMPLEMENTATION_HANDOFF: npm install')
console.log(JSON.stringify({ type: 'thread.started', thread_id: '11111111-1111-1111-1111-111111111111' }))
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 } }))
`)
  chmodSync(file, 0o755)
  return file
}

// tmp-git репо с plans/x.md (plan-path должен лежать внутри cwd).
function repoWithPlan(t: { after: (fn: () => void) => void }): { cwd: string; plan: string; fake: string } {
  const cwd = tmp('sidecar-implement-')
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  spawnSync('git', ['init', '-q'], { cwd })
  mkdirSync(join(cwd, 'plans'), { recursive: true })
  writeFileSync(join(cwd, 'plans', 'x.md'), '# Plan')
  return { cwd, plan: 'plans/x.md', fake: fakeCodex(cwd) }
}

function call(cwd: string, fake: string | null, args: string[], extraEnv: Record<string, string> = {}) {
  const env: Record<string, string> = { ...(process.env as any), ...extraEnv }
  if (fake) env.SIDECAR_BIN_CODEX = fake
  return spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' })
}

test('start без sidecar-конфига → needs_choice, state-директория не создана', (t) => {
  const { cwd, plan } = repoWithPlan(t)
  const run = call(cwd, null, ['start', plan])
  assert.equal(run.status, 0, run.stderr)
  const out = JSON.parse(run.stdout)
  assert.equal(out.needs_choice, true)
  assert.ok(Array.isArray(out.candidates))
  assert.ok(!existsSync(join(cwd, '.sidecar-implement')), 'state dir must not be created on needs_choice')
})

test('start → handoff-pending; resume без result-file → ошибка; resume с result-file → done; finish → cleanup', (t) => {
  const { cwd, plan, fake } = repoWithPlan(t)

  // 1. start с fake-codex, который печатает IMPLEMENTATION_HANDOFF.
  const r1 = call(cwd, fake, ['start', plan, '--profile=codex'], { FAKE_MESSAGE_TEXT: '## Handoff requests\n1. npm install\nIMPLEMENTATION_HANDOFF: npm install' })
  assert.equal(r1.status, 0, r1.stderr)
  const o1 = JSON.parse(r1.stdout)
  assert.equal(o1.handoff, true)
  assert.equal(o1.handoff_reason, 'npm install')
  assert.equal(o1.done, false)
  assert.equal(o1.checkpoint, 1)
  assert.equal(o1.agent, 'codex')
  assert.equal(o1.message_path, `.sidecar-implement/x/checkpoint-1-message.md`)
  assert.equal(o1.max_checkpoints, 14)

  const statePath = join(cwd, '.sidecar-implement', 'x', 'state.json')
  const state = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.equal(state.status, 'handoff-pending')
  assert.equal(state.agent, 'codex')
  assert.equal(state.plan_path, 'plans/x.md')
  assert.equal(state.session_id, '11111111-1111-1111-1111-111111111111')
  assert.ok('adapter_extra' in state, 'state must carry adapter_extra instead of codex fields')
  assert.ok(!('codex_overrides' in state) && !('model_provider' in state))

  // .gitignore: первая инициализация прячет .sidecar-implement/ от git.
  const gi = readFileSync(join(cwd, '.gitignore'), 'utf8')
  assert.ok(gi.split(/\r?\n/).some((line) => line.trim() === '.sidecar-implement/'), 'gitignore must list .sidecar-implement/')

  // prompt-файл чекпоинта записан (контракт исходника).
  assert.ok(existsSync(join(cwd, '.sidecar-implement', 'x', 'checkpoint-1-prompt.md')))

  // 2. resume без --result-file в handoff-pending → ошибка.
  const r2 = call(cwd, fake, ['resume', plan])
  assert.notEqual(r2.status, 0)
  assert.match(r2.stderr, /run is waiting on a handoff: pass --result-file=<path>/)

  // 3. resume с --result-file, fake печатает IMPLEMENTATION_COMPLETE → done.
  writeFileSync(join(cwd, 'results.md'), 'All tests pass: 42 passed, 0 failed.')
  const r3 = call(cwd, fake, ['resume', plan, '--result-file=results.md'], { FAKE_MESSAGE_TEXT: 'Everything is implemented.\nIMPLEMENTATION_COMPLETE' })
  assert.equal(r3.status, 0, r3.stderr)
  const o3 = JSON.parse(r3.stdout)
  assert.equal(o3.done, true)
  assert.equal(o3.blocked, false)
  assert.equal(o3.handoff, false)
  assert.equal(o3.checkpoint, 2)
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).status, 'complete-pending')

  // 4. finish --reason=complete → cleaned_up, summary, директория удалена.
  const r4 = call(cwd, fake, ['finish', plan, '--reason=complete'])
  assert.equal(r4.status, 0, r4.stderr)
  const o4 = JSON.parse(r4.stdout)
  assert.equal(o4.cleaned_up, true)
  assert.equal(o4.summary_path, null)
  assert.match(o4.summary, /# sidecar-implement summary — plans\/x\.md/)
  assert.match(o4.summary, /\*\*Agent\/Profile:\*\* codex\/codex/)
  assert.ok(!existsSync(join(cwd, '.sidecar-implement', 'x')), 'state dir must be removed after clean finish')

  // 5. reset на пустом месте → no state dir.
  const r5 = call(cwd, fake, ['reset', plan])
  assert.equal(r5.status, 0, r5.stderr)
  assert.deepEqual(JSON.parse(r5.stdout), { archived: false, reason: 'no state dir' })
})

test('blocked-путь: finish --reason=blocked сохраняет state и final-summary.md', (t) => {
  const { cwd, plan, fake } = repoWithPlan(t)
  const r1 = call(cwd, fake, ['start', plan, '--profile=codex'], { FAKE_MESSAGE_TEXT: 'IMPLEMENTATION_BLOCKED: missing spec for module X' })
  assert.equal(r1.status, 0, r1.stderr)
  const o1 = JSON.parse(r1.stdout)
  assert.equal(o1.done, true)
  assert.equal(o1.blocked, true)
  assert.equal(o1.blocked_reason, 'missing spec for module X')

  const r2 = call(cwd, fake, ['finish', plan, '--reason=blocked'])
  assert.equal(r2.status, 0, r2.stderr)
  const o2 = JSON.parse(r2.stdout)
  assert.equal(o2.cleaned_up, false)
  assert.equal(o2.summary_path, '.sidecar-implement/x/final-summary.md')
  assert.match(o2.state.blocked_reason, /missing spec for module X/)
  const summary = readFileSync(join(cwd, o2.summary_path), 'utf8')
  assert.match(summary, /- \*\*Blocked reason:\*\* missing spec for module X/)
  assert.match(summary, /\[checkpoint-1-message\.md\]\(\.\/checkpoint-1-message\.md\)/)
})

test('U21 (implement): stallMin закрепляется в состоянии реализации', (t) => {
  const { cwd, plan, fake } = repoWithPlan(t)
  const config = (stallMin: number) => JSON.stringify({ sidecar: { profile: 'codex', profiles: { codex: { agent: 'codex', stallMin } } } })
  const stateOf = () => JSON.parse(readFileSync(join(cwd, '.sidecar-implement', 'x', 'state.json'), 'utf8'))
  mkdirSync(join(cwd, '.claude'), { recursive: true })
  writeFileSync(join(cwd, '.claude', 'dev-conventions.json'), config(3))
  const started = call(cwd, fake, ['start', plan], { FAKE_MESSAGE_TEXT: 'работаю дальше' })
  assert.equal(started.status, 0, started.stderr)
  assert.equal(stallThresholdMin(stateOf()), 3)
  writeFileSync(join(cwd, '.claude', 'dev-conventions.json'), config(20))
  const resumed = call(cwd, fake, ['resume', plan], { FAKE_MESSAGE_TEXT: 'работаю дальше' })
  assert.equal(resumed.status, 0, resumed.stderr)
  assert.equal(stallThresholdMin(stateOf()), 3, 'правка профиля не меняет порог начатого прогона')
})
