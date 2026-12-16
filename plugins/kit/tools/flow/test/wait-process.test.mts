import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { stateDirFor } from '../../sidecar/src/common.mts'
import { guard } from '../src/guard.mts'
import { markerPath } from '../src/waiting.mts'
import { begin, initTestRepository, readStateFile, tempRoot } from './support.mts'

const CLI = fileURLToPath(new URL('../cli/main.mts', import.meta.url))
const SIDECAR = fileURLToPath(new URL('../../sidecar/cli/main.mts', import.meta.url))
const JOB = '33333333-3333-3333-3333-333333333333'
const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' })
after(() => sleeper.kill())

// Родитель потомка: этот скрипт; он живёт, пока не появится файл-вентиль, затем завершается (родитель потомка исчезает).
const LAUNCHER = `
const { spawn } = require('node:child_process')
const { existsSync, openSync } = require('node:fs')
const [cli, out, cwd, gate, ...args] = process.argv.slice(1)
const fd = openSync(out, 'w')
const child = spawn(process.execPath, [cli, ...args], { cwd, detached: true, stdio: ['ignore', fd, fd] })
console.log(child.pid)
child.unref()
setInterval(() => { if (existsSync(gate)) process.exit(0) }, 50)
`

async function launch(cli: string, out: string, cwd: string, gate: string, ...args: string[]): Promise<number> {
  const launcher = spawn(process.execPath, ['-e', LAUNCHER, cli, out, cwd, gate, ...args], { stdio: ['ignore', 'pipe', 'inherit'] })
  return new Promise<number>(resolve => launcher.stdout.once('data', chunk => resolve(Number(String(chunk).trim()))))
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const childrenOf = (pid: number): number[] => spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number)

async function until(condition: () => boolean, ms = 10_000): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (condition()) return true
    await delay(50)
  }
  return condition()
}

function openShow(root: string): string {
  initTestRepository(root)
  begin(root, 'A2')
  const resultFile = join(root, 'tmp', 'flow', 'A2', 'result.json')
  const state = readStateFile(root, 'A2')
  writeFileSync(join(root, 'tmp', 'flow', 'A2.json'), JSON.stringify({ ...state, session: { stage: 'spec', draft: 'd', target: 't', resultFile, draftHash: 'h', status: 'open', startedAt: '2026-11-23T00:00:00.000Z' } }))
  return resultFile
}

// Фоновое ревью с живым заданием sidecar; возвращает путь черновика от корня.
function waitingReview(root: string): string {
  initTestRepository(root)
  begin(root, 'A2')
  const rel = 'tmp/drafts/a2-design.md'
  const draft = join(root, rel)
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, '# Спека')
  const state = readStateFile(root, 'A2')
  writeFileSync(join(root, 'tmp', 'flow', 'A2.json'), JSON.stringify({ ...state, reviews: { spec: { status: 'waiting', jobId: JOB, draft, draftHash: 'h' } } }))
  const { dir } = stateDirFor({ abs: draft, rel, cwd: root }, '.doc-review', 'doc_path')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'active-job.json'), JSON.stringify({ id: JOB, hash: 'h', pid: sleeper.pid }))
  return rel
}

test('B1 I1: штатный выход и SIGTERM снимают маркер, после SIGKILL он остаётся устаревшим', async () => {
  for (const mode of ['exit', 'SIGTERM', 'SIGKILL'] as const) {
    const root = tempRoot()
    const resultFile = openShow(root)
    const child = spawn(process.execPath, [CLI, 'wait', '--task', 'A2'], { cwd: root, stdio: 'ignore' })
    const exited = new Promise(resolve => child.on('exit', resolve))
    assert.ok(await until(() => existsSync(markerPath(root, 'A2'))), `${mode}: маркер не появился`)

    if (mode === 'exit') writeFileSync(resultFile, JSON.stringify({ decision: 'dismissed' }))
    else child.kill(mode)
    await exited

    if (mode === 'SIGKILL') {
      assert.ok(existsSync(markerPath(root, 'A2')), 'после SIGKILL маркер остаётся')
      assert.equal(guard({ root, event: 'stop', branch: 'task-a2' }).decision, 'deny')
    } else {
      assert.equal(existsSync(markerPath(root, 'A2')), false, mode)
    }
  }
})

test('B1 I2: потеря родителя завершает flow wait (показ и ревью) ответом blocked, вложенный процесс тоже завершается', async () => {
  for (const kind of ['показ', 'ревью'] as const) {
    const root = tempRoot()
    if (kind === 'показ') openShow(root)
    else waitingReview(root)
    const out = join(root, 'wait.out')
    const gate = join(root, 'gate')

    const pid = await launch(CLI, out, root, gate, 'wait', '--task', 'A2')
    assert.ok(pid > 0, kind)
    assert.ok(await until(() => existsSync(markerPath(root, 'A2'))), `${kind}: ожидание не началось`)

    // Вложенный sidecar виден как потомок flow wait; его pid фиксируется до потери родителя.
    let nested: number[] = []
    if (kind === 'ревью') {
      assert.ok(await until(() => (nested = childrenOf(pid)).length > 0, 8000), 'вложенный sidecar не найден')
    }

    writeFileSync(gate, '')
    const lost = Date.now()
    assert.ok(await until(() => !alive(pid), 12_000), `${kind}: flow wait не завершился`)

    assert.ok(Date.now() - lost < 10_000, `${kind}: дольше 10 секунд`)
    const response = JSON.parse(readFileSync(out, 'utf8'))
    assert.equal(response.result, 'blocked', kind)
    assert.match(response.reason, /родител/, kind)
    assert.equal(existsSync(markerPath(root, 'A2')), false, kind)
    for (const child of nested) assert.equal(alive(child), false, `${kind}: остался вложенный процесс ${child}`)
  }
})

test('B1 I3: прямой sidecar review wait выходит при потере родителя', async () => {
  const root = tempRoot()
  const rel = waitingReview(root)
  const out = join(root, 'review.out')
  const gate = join(root, 'gate')

  const pid = await launch(SIDECAR, out, root, gate, 'review', 'wait', rel, `--id=${JOB}`)
  await delay(1000)
  assert.ok(alive(pid), 'review wait должен ждать, пока родитель жив')

  writeFileSync(gate, '')
  const lost = Date.now()
  assert.ok(await until(() => !alive(pid), 12_000), 'review wait не завершился')

  assert.ok(Date.now() - lost < 10_000)
  assert.match(readFileSync(out, 'utf8'), /parent process exited/)
})
