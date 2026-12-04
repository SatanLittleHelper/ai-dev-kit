import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// Порт skills/doc-review/test/background.test.mjs: cli — точка входа группы review (src/review/cli.mts).
const cli = fileURLToPath(new URL('../src/review/cli.mts', import.meta.url))

test('background next can be awaited repeatedly without starting the agent again', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'sidecar-review-background-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'plan.md'), '# Test')
  writeFileSync(join(cwd, 'codex'), `#!/bin/sh
echo launch >> launches
sleep 1
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--output-last-message" ]; then
    shift
    echo "VERDICT: NO_MAJOR_ISSUES" > "$1"
    break
  fi
  shift
done
echo '{"type":"thread.started","thread_id":"12345678-1234-1234-1234-123456789abc"}'
echo '{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":70,"output_tokens":20}}'
`, { mode: 0o755 })
  const call = (...args: string[]) => {
    const run = spawnSync(process.execPath, [cli, ...args], {
      cwd, env: { ...process.env, PATH: `${cwd}:${process.env.PATH}` }, encoding: 'utf8',
    })
    assert.equal(run.status, 0, run.stderr)
    return JSON.parse(run.stdout)
  }
  // --profile=codex: needs_choice резолвится на первой итерации worker-a (в tmp-репо нет sidecar-конфига).
  const started = call('next', 'plan.md', '--background', '--agent=codex', '--profile=codex')
  assert.equal(call('next', 'plan.md', '--background', '--profile=codex').id, started.id)
  assert.equal(call('wait', 'plan.md', '--timeout=0').result, 'pending')
  const outcome = call('wait', 'plan.md')
  assert.equal(outcome.verdict, 'NO_MAJOR_ISSUES')
  assert.deepEqual(call('wait', 'plan.md'), outcome)
  const usage = call('usage', 'plan.md')
  assert.equal(usage.iterations.length, 1)
  assert.equal(usage.iterations[0].agent, 'codex')
  assert.equal(usage.usage[0].uncachedInput, 30)
  assert.equal(usage.usage[0].calls, 1)
})

test('--agent — только метка хоста в usage-логе; backend из конфига, не из --agent (background)', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'sidecar-review-host-label-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'plan.md'), '# Test')
  // Проектный конфиг: backend=codex (настроенный). --agent=myhost — метка хоста (flow submit).
  mkdirSync(join(cwd, '.claude'), { recursive: true })
  writeFileSync(join(cwd, '.claude', 'dev-conventions.json'), JSON.stringify({ sidecar: { profile: 'codex' } }))
  writeFileSync(join(cwd, 'codex'), `#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--output-last-message" ]; then
    shift
    echo "VERDICT: NO_MAJOR_ISSUES" > "$1"
    break
  fi
  shift
done
echo '{"type":"thread.started","thread_id":"12345678-1234-1234-1234-123456789abc"}'
echo '{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":70,"output_tokens":20}}'
`, { mode: 0o755 })
  const call = (...args: string[]) => {
    const run = spawnSync(process.execPath, [cli, ...args], {
      cwd, env: { ...process.env, PATH: `${cwd}:${process.env.PATH}` }, encoding: 'utf8',
    })
    assert.equal(run.status, 0, run.stderr)
    return JSON.parse(run.stdout)
  }
  // Запускаем БЕЗ --profile: backend обязан прийти из конфига (codex). --agent=myhost (не валидный
  // backend id) уходит только в usage как метка хоста. Мост resolveFlags вёл бы worker-`next` на
  // backend=myhost → «unknown agent» → падение воркера (RED).
  const started = call('next', 'plan.md', '--background', '--agent=myhost')
  const outcome = call('wait', 'plan.md')
  assert.equal(outcome.verdict, 'NO_MAJOR_ISSUES')
  assert.equal(outcome.agent, 'codex', 'backend = настроенный codex, не метка хоста')
  const usage = call('usage', 'plan.md')
  assert.equal(usage.iterations[0].agent, 'myhost', 'usage-лог хранит метку хоста из --agent')
})

test('session report counts each cumulative sample once within the selected interval', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'sidecar-review-usage-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'plan.md'), '# Test')
  const log = join(cwd, 'session.jsonl')
  const entry = (seconds: string, count: number) => JSON.stringify({
    timestamp: `2026-12-03T09:00:${seconds}Z`, type: 'event_msg',
    payload: { type: 'token_count', info: {
      total_token_usage: { total_tokens: count },
      last_token_usage: { input_tokens: 100, cached_input_tokens: 75, output_tokens: 5 },
    } },
  })
  writeFileSync(log, [entry('01', 105), entry('02', 105), entry('03', 210), '{'].join('\n'))
  const run = spawnSync(process.execPath, [
    cli, 'usage', 'plan.md', `--session-log=${log}`,
    '--since=2026-12-03T09:00:02Z', '--until=2026-12-03T09:00:04Z',
  ], { cwd, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(JSON.parse(run.stdout).main.totals, {
    calls: 1, input: 100, cachedInput: 75, output: 5, uncachedInput: 25,
  })
})
