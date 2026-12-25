import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getStatus } from '../src/flow.mts'
import { begin, closeThrough, docPath, expectOk, tempRoot } from './support.mts'
import { gitRepo, put, statusline } from './statusline-support.mts'

const CLI = fileURLToPath(new URL('../cli/main.mts', import.meta.url))
const PAST = new Date('2020-01-01T00:00:00Z')

// Содержимое, mtime и список файлов состояния вместе с каталогом tmp/flow.
function fingerprint(root: string): string {
  const dir = join(root, 'tmp', 'flow')
  return JSON.stringify({
    dir: statSync(dir).mtimeMs,
    files: readdirSync(dir).sort().map(name => ({ name, mtime: statSync(join(dir, name)).mtimeMs, content: statSync(join(dir, name)).isFile() ? readFileSync(join(dir, name), 'utf8') : null })),
  })
}

// Старые mtime: любая запись после этого заметна по смене времени, даже если байты те же.
function age(root: string): void {
  const dir = join(root, 'tmp', 'flow')
  for (const name of readdirSync(dir)) if (statSync(join(dir, name)).isFile()) utimesSync(join(dir, name), PAST, PAST)
  utimesSync(dir, PAST, PAST)
}

const hasLock = (root: string): boolean => readdirSync(join(root, 'tmp', 'flow')).some(name => name.endsWith('.lock'))

// Строка, которую по сохранённому состоянию собрал бы `flow status` после своих сбросов.
function lineAfterStatus(root: string): string {
  const status = expectOk(getStatus({ root, id: 'A1' }))
  return `A1 ${status.current ?? '✓'} ${status.stages.filter(stage => stage.status !== 'pending').length}/${status.stages.length}`
}

test('U14: файлы состояния и каталог не меняются', () => {
  const root = gitRepo()
  put(root, 'A1', { done: 2 })
  age(root)
  const before = fingerprint(root)

  const result = statusline(root)

  assert.deepEqual(result, { out: 'A1 spec 2/11', err: '', code: 0 })
  assert.equal(fingerprint(root), before)
  assert.equal(hasLock(root), false)
})

test('U15: изменённый согласованный документ не приводит к записи состояния', () => {
  const root = gitRepo()
  begin(root)
  closeThrough(root, 'A1', 'spec')
  writeFileSync(docPath(root, 'spec'), 'правка после согласования')
  age(root)
  const before = fingerprint(root)

  const result = statusline(root)

  assert.deepEqual(result, { out: 'A1 test-plan 3/11', err: '', code: 0 })
  assert.equal(fingerprint(root), before)
  assert.equal(hasLock(root), false)
})

test('U16: изменённый документ — строка прежняя до команды, сбрасывающей стадии', () => {
  const root = gitRepo()
  begin(root)
  closeThrough(root, 'A1', 'spec')
  const s0 = statusline(root).out

  writeFileSync(docPath(root, 'spec'), 'правка')
  const s1 = statusline(root).out
  const expected = lineAfterStatus(root)
  const s2 = statusline(root).out

  assert.equal(s0, 'A1 test-plan 3/11')
  assert.equal(s1, s0)
  assert.equal(s2, expected)
  assert.equal(s2, 'A1 test-plan 3/11')
})

test('U17: удалённый документ — строка прежняя, flow status блокирует без сброса стадий', () => {
  const root = gitRepo()
  begin(root)
  closeThrough(root, 'A1', 'spec')
  const s0 = statusline(root).out
  const stateFile = join(root, 'tmp', 'flow', 'A1.json')
  const before = readFileSync(stateFile, 'utf8')

  rmSync(docPath(root, 'spec'))
  const s1 = statusline(root).out
  const status = getStatus({ root, id: 'A1' })
  const s2 = statusline(root).out

  assert.equal(s0, 'A1 test-plan 3/11')
  assert.equal(s1, s0)
  assert.equal(status.result, 'blocked')
  assert.equal(s2, s0)
  assert.equal(readFileSync(stateFile, 'utf8'), before)
})

test('E2: stdin не влияет на вывод и не читается', () => {
  const root = gitRepo()
  put(root, 'A1', { done: 2 })
  const stdinJson = JSON.stringify({ workspace: { project_dir: root }, context_window: { used_percentage: 42 } })

  const closed = spawnSync(process.execPath, [CLI, 'statusline'], { cwd: root, env: { ...process.env, KIT_ACTIVITY_DIR: join(root, 'activity') }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000 })
  const piped = spawnSync(process.execPath, [CLI, 'statusline'], { cwd: root, env: { ...process.env, KIT_ACTIVITY_DIR: join(root, 'activity') }, encoding: 'utf8', input: stdinJson, timeout: 15_000 })

  for (const result of [closed, piped]) {
    assert.deepEqual([result.stdout, result.stderr, result.status, result.signal], ['A1 spec 2/11', '', 0, null])
  }
})

test('E3: нет сети и посторонних процессов', () => {
  const root = gitRepo()
  put(root, 'A1', { done: 2 })
  const support = tempRoot()
  const watcher = join(support, 'watch.mjs')
  const log = join(support, 'watch.log')
  writeFileSync(watcher, `
import cp from 'node:child_process'
import net from 'node:net'
import tls from 'node:tls'
import http from 'node:http'
import https from 'node:https'
import dns from 'node:dns'
import { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const note = entry => appendFileSync(process.env.FLOW_WATCH_LOG, JSON.stringify(entry) + '\\n')
const watch = (target, names, kind) => {
  for (const name of names) {
    const original = target[name]
    if (typeof original !== 'function') continue
    target[name] = function (...args) {
      note({ kind, name, command: String(args[0]), args: Array.isArray(args[1]) ? args[1] : [] })
      return original.apply(this, args)
    }
  }
}

watch(cp, ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'], 'process')
watch(net.Socket.prototype, ['connect'], 'net')
watch(net, ['connect', 'createConnection'], 'net')
watch(tls, ['connect'], 'net')
watch(http, ['request', 'get'], 'net')
watch(https, ['request', 'get'], 'net')
watch(dns, ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny'], 'net')
watch(dns.promises, ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny'], 'net')
const nativeFetch = globalThis.fetch
globalThis.fetch = (...args) => { note({ kind: 'net', name: 'fetch' }); return nativeFetch(...args) }
syncBuiltinESMExports()
`)

  const result = spawnSync(process.execPath, ['--import', watcher, CLI, 'statusline'], { cwd: root, encoding: 'utf8', env: { ...process.env, KIT_ACTIVITY_DIR: join(root, 'activity'), FLOW_WATCH_LOG: log }, timeout: 15_000 })
  const entries: { kind: string; command: string; args: string[] }[] = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  const processes = entries.filter(entry => entry.kind === 'process').map(entry => [entry.command, ...entry.args].join(' '))

  assert.deepEqual([result.stdout, result.stderr, result.status], ['A1 spec 2/11', '', 0])
  assert.deepEqual(entries.filter(entry => entry.kind === 'net'), [])
  assert.deepEqual(processes, ['git rev-parse --show-toplevel'])
})
