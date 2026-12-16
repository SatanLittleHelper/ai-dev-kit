import assert from 'node:assert/strict'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { stateDirFor } from '../../sidecar/src/common.mts'
import { guard } from '../src/guard.mts'
import { restartStage } from '../src/restart.mts'
import { awaitingPath, claim, clearAwaiting, markerPath, readMarker, writeAwaiting } from '../src/waiting.mts'
import type { Marker, Probe } from '../src/waiting.mts'
import { begin, closeThrough, readStateFile, tempRoot } from './support.mts'

const BRANCH = 'task-flow-f1'
const NOW = new Date(2026, 11, 16)
const SESSION = { stage: 'spec', draft: 'd', target: 't', resultFile: 'r1', draftHash: 'h', status: 'open', startedAt: '2026-11-23T00:00:00.000Z' }
const QUIET = { result: 'guard', decision: 'allow' }
// Идентификаторы заданий sidecar — UUID: так их проверяет activeReview.
const JOB = '11111111-1111-1111-1111-111111111111'
const OTHER = '22222222-2222-2222-2222-222222222222'

const probe = (...alive: number[]): Probe => ({ alive: pid => alive.includes(pid), started: pid => (alive.includes(pid) ? `S${pid}` : null) })
const stop = (root: string, withProbe: Probe) => guard({ root, event: 'stop', branch: BRANCH, probe: withProbe })
const marker = (pid: number, target: string, started = `S${pid}`): Marker => ({ pid, started, target, at: '2026-11-23T00:00:00.000Z' })

function patch(root: string, extra: object): void {
  writeFileSync(join(root, 'tmp', 'flow', 'F1.json'), JSON.stringify({ ...readStateFile(root, 'F1'), ...extra }))
}

function showing(root: string): void {
  begin(root, 'F1')
  patch(root, { session: SESSION })
}

const draftOf = (root: string): string => join(root, 'tmp', 'drafts', 'f1-design.md')

function reviewing(root: string, jobId = JOB): void {
  begin(root, 'F1')
  patch(root, { reviews: { spec: { status: 'waiting', jobId, draft: draftOf(root), draftHash: 'h' } } })
}

// Задание sidecar: active-job.json (по умолчанию с живым процессом); возвращает каталог состояния ревью.
function activeJob(root: string, jobId = JOB, pid = process.pid): string {
  const draft = draftOf(root)
  const { dir } = stateDirFor({ abs: draft, rel: relative(root, draft), cwd: root }, '.doc-review', 'doc_path')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'active-job.json'), JSON.stringify({ id: jobId, hash: 'h', pid }))
  return dir
}

function putMarker(root: string, value: Marker): void {
  mkdirSync(join(root, 'tmp', 'flow', 'F1'), { recursive: true })
  writeFileSync(markerPath(root, 'F1'), JSON.stringify(value))
}

test('B1 U19: живой маркер текущего показа разрешает остановку без сообщения', () => {
  const root = tempRoot()
  showing(root)
  putMarker(root, marker(4242, 'show:r1'))

  assert.deepEqual(stop(root, probe(4242)), QUIET)
})

test('B1 U20: активное фоновое ревью с живым маркером задания разрешает остановку молча', () => {
  const root = tempRoot()
  reviewing(root)
  putMarker(root, marker(4242, `review:${JOB}`))

  assert.deepEqual(stop(root, probe(4242)), QUIET)
})

test('B1 U21: без ожидания напоминание остаётся', () => {
  const shown = tempRoot()
  showing(shown)
  const first = stop(shown, probe())
  assert.equal(first.decision, 'deny')
  assert.match(first.message ?? '', /flow wait/)

  const reviewed = tempRoot()
  reviewing(reviewed)
  const second = stop(reviewed, probe())
  assert.equal(second.decision, 'deny')
  assert.match(second.message ?? '', /F1/)
})

test('B1 U22: устаревший, повреждённый и чужой маркер не разрешают остановку', () => {
  const variants: [string, (root: string) => void, Probe][] = [
    ['мёртвый процесс', root => putMarker(root, marker(4242, 'show:r1')), probe()],
    ['время запуска не совпало', root => putMarker(root, marker(4242, 'show:r1', 'другое')), probe(4242)],
    ['повреждённый файл', root => { mkdirSync(join(root, 'tmp', 'flow', 'F1'), { recursive: true }); writeFileSync(markerPath(root, 'F1'), '{') }, probe(4242)],
    ['цель другого показа', root => putMarker(root, marker(4242, 'show:old')), probe(4242)],
  ]
  for (const [name, arrange, alive] of variants) {
    const root = tempRoot()
    showing(root)
    arrange(root)

    assert.equal(stop(root, alive).decision, 'deny', name)
  }
})

test('B1 U23: маркер старого задания ревью и чужой переход не разрешают остановку для нового показа', () => {
  const root = tempRoot()
  showing(root)
  putMarker(root, marker(4242, `review:${OTHER}`))

  assert.equal(stop(root, probe(4242)).decision, 'deny')

  // Переход начат для другого документа, а показ в состоянии относится к иному: не тот показ.
  putMarker(root, { ...marker(4242, `review:${OTHER}`), transition: { from: `review:${OTHER}`, draft: 'other.md', stage: 'spec' } })
  assert.equal(stop(root, probe(4242)).decision, 'deny')
})

test('B1 U26: маркер снимает только его владелец', () => {
  const root = tempRoot()
  begin(root, 'F1')
  const mine = probe(process.pid)

  const first = claim(root, 'F1', 'show:r1', mine)
  assert.ok(first.ok)
  putMarker(root, marker(9999, 'show:r1'))
  first.ok && first.lease.release()
  assert.equal(readMarker(root, 'F1')?.pid, 9999)

  rmSync(markerPath(root, 'F1'))
  const second = claim(root, 'F1', 'show:r1', mine)
  assert.ok(second.ok)
  second.ok && second.lease.release()
  assert.equal(readMarker(root, 'F1'), null)
})

test('B1 U27: после stall признак «ждём ответа пользователя» разрешает остановку до следующего flow wait', () => {
  const root = tempRoot()
  reviewing(root)
  activeJob(root)
  writeAwaiting(root, 'F1', { job: JOB, period: 5 })

  assert.deepEqual(stop(root, probe()), QUIET)

  clearAwaiting(root, 'F1')
  assert.equal(stop(root, probe()).decision, 'deny')
})

test('B1 U28: новый вызов заменяет устаревший маркер', () => {
  const root = tempRoot()
  begin(root, 'F1')
  putMarker(root, marker(111, 'show:r1'))

  const claimed = claim(root, 'F1', 'show:r1', probe(process.pid))

  assert.ok(claimed.ok)
  assert.equal(readMarker(root, 'F1')?.pid, process.pid)
})

test('B1 U29: время запуска процесса недоступно — маркер устаревший', () => {
  const root = tempRoot()
  showing(root)
  putMarker(root, marker(4242, 'show:r1'))

  assert.equal(stop(root, { alive: () => true, started: () => null }).decision, 'deny')
})

test('B1 U30: признак привязан к фактически активному заданию ревью и устаревает вместе с ним', () => {
  const variants: [string, (root: string) => void][] = [
    ['в состоянии другое задание', root => { reviewing(root, OTHER); activeJob(root) }],
    ['в состоянии нет ревью', root => { begin(root, 'F1'); activeJob(root) }],
    ['задание завершилось, результат записан', root => { reviewing(root); writeFileSync(join(activeJob(root), `job-${JOB}-result.json`), '{}') }],
    ['процесс задания мёртв', root => { reviewing(root); activeJob(root, JOB, 2_000_000_000) }],
    ['active-job.json снят', root => { reviewing(root) }],
  ]
  for (const [name, arrange] of variants) {
    const root = tempRoot()
    arrange(root)
    writeAwaiting(root, 'F1', { job: JOB, period: 5 })

    assert.equal(stop(root, probe()).decision, 'deny', name)
  }
})

test('B1 U31: явное прерывание через flow restart снимает признак', () => {
  const root = tempRoot()
  reviewing(root)
  activeJob(root)
  writeAwaiting(root, 'F1', { job: JOB, period: 5 })

  const response = restartStage({ root, id: 'F1', stage: 'spec', reason: 'прервано пользователем', now: NOW })

  assert.equal(response.result, 'ok')
  assert.equal(existsSync(awaitingPath(root, 'F1')), false)
  assert.equal(stop(root, probe()).decision, 'deny')
})

test('B1 U32: остальные ветки guard не меняются', () => {
  const root = tempRoot()
  begin(root, 'F1')
  const none = probe()

  const open = stop(root, none)
  assert.equal(open.decision, 'deny')
  assert.match(open.message ?? '', /spec/)
  assert.equal(guard({ root, event: 'stop', branch: BRANCH, stopActive: true, probe: none }).decision, 'allow')
  assert.match(guard({ root, event: 'session-start', branch: BRANCH, probe: none }).message ?? '', /Задача F1/)

  closeThrough(root, 'F1', 'implement')
  for (const event of ['push', 'pr'] as const) {
    assert.equal(guard({ root, event, branch: BRANCH, probe: none }).decision, 'deny', event)
  }
})
