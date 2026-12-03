// Dispatcher-контракт cli/main.mts: группы review/implement + error-конверт
// {"ok":false,"error":"…","hint":"…"} в stdout, «sidecar: …» в stderr, exitCode из SidecarError.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { tmp } from './helpers.mts'

const cli = fileURLToPath(new URL('../cli/main.mts', import.meta.url))

function call(cwd: string, args: string[], extraEnv: Record<string, string> = {}) {
  const env: Record<string, string> = { ...(process.env as any), ...extraEnv }
  return spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' })
}

function repoWithDoc(): { cwd: string; doc: string } {
  const cwd = tmp('sidecar-cli-')
  mkdirSync(join(cwd, 'docs'), { recursive: true })
  writeFileSync(join(cwd, 'docs', 'x.md'), '# Doc')
  return { cwd, doc: 'docs/x.md' }
}

test('без аргументов → usage-текст, exit 0', () => {
  const cwd = tmp('sidecar-cli-')
  try {
    const run = call(cwd, [])
    assert.equal(run.status, 0, run.stderr)
    assert.match(run.stdout, /Usage:/)
    assert.match(run.stdout, /sidecar review/)
    assert.match(run.stdout, /sidecar implement/)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('review status на несуществующем doc → error-конверт в stdout + sidecar: в stderr + exit 1', () => {
  const cwd = tmp('sidecar-cli-')
  try {
    const run = call(cwd, ['review', 'status', 'docs/missing.md'])
    assert.equal(run.status, 1, run.stderr)
    const env = JSON.parse(run.stdout)
    assert.equal(env.ok, false)
    assert.match(env.error, /^doc not found/)
    assert.equal(env.hint, undefined, 'no hint for a plain doc-not-found error')
    assert.match(run.stderr, /^sidecar: doc not found/)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('неизвестная группа → exit 1', () => {
  const cwd = tmp('sidecar-cli-')
  try {
    const run = call(cwd, ['bogus', 'status'])
    assert.equal(run.status, 1)
    // Dispatcher закрывает конверт: stdout — валидный JSON-конверт, stderr — «sidecar: …».
    const env = JSON.parse(run.stdout)
    assert.equal(env.ok, false)
    assert.match(run.stderr, /^sidecar: /)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('ошибка --profile прокидывается в error-конверт (exit 1)', () => {
  const { cwd, doc } = repoWithDoc()
  try {
    const run = call(cwd, ['review', 'next', doc, '--profile=does-not-exist'])
    assert.equal(run.status, 1, run.stderr)
    const env = JSON.parse(run.stdout)
    assert.equal(env.ok, false)
    assert.match(env.error, /unknown profile "does-not-exist"/)
    assert.match(run.stderr, /^sidecar: unknown profile/)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

// Файк codex: пишет в stdout транзитную строку (ловится TRANSIENT_STREAM_RE), затем выходит с
// ненулевым кодом — бэкенд кидает SidecarError с hint, петля ретраит, а финальный throw
// закрывает диспетчер. Проверяем, что в stderr ровно ОДИН «hint:» (без дубля от петли).
function fakeTransientCodex(dir: string): string {
  const file = join(dir, 'fake-transient-codex.mjs')
  writeFileSync(file, `#!/usr/bin/env node
console.log('stream disconnected before completion')
process.exit(1)
`)
  chmodSync(file, 0o755)
  return file
}

test('transient-ретраи: в stderr не более одного «hint:» (без дубля от петли)', () => {
  const { cwd, doc } = repoWithDoc()
  const fake = fakeTransientCodex(cwd)
  try {
    const run = call(cwd, ['review', 'next', doc, '--profile=codex'], { SIDECAR_BIN_CODEX: fake })
    assert.equal(run.status, 1, run.stderr)
    const env = JSON.parse(run.stdout)
    assert.equal(env.ok, false)
    assert.match(env.error, /exited with code 1/)
    // Диспетчер закрывает конверт: «sidecar:» ровно один раз.
    const sidecarLines = run.stderr.split(/\r?\n/).filter((l) => l.startsWith('sidecar: '))
    assert.equal(sidecarLines.length, 1, run.stderr)
    // hint — только от диспетчера, не более одного.
    const hintLines = run.stderr.split(/\r?\n/).filter((l) => l.startsWith('hint: '))
    assert.equal(hintLines.length, 1, `expected exactly one hint line, got ${hintLines.length}:\n${run.stderr}`)
    assert.match(run.stderr, /retrying \(/, 'loop must still report the transient retries')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
