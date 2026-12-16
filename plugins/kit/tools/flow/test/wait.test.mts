import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { submitDraft } from '../src/submit.mts'
import { getStatus } from '../src/flow.mts'
import { syncDrift } from '../src/drift.mts'
import { waitForDecision } from '../src/wait.mts'
import { begin, closeThrough, docPath, expectBlocked, expectNeedsInput, readStateFile, stageOf, tempRoot } from './support.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'
import type { StubOptions } from './runners-support.mts'

const SPEC = '# Спека\n\nОписание поведения команды wait на русском языке.'
const NOW = new Date(2026, 10, 23)
const CONVERGED = { iter: 1, max: 3, verdict: 'NO_MAJOR_ISSUES', converged: true, blocking: 0, reportPath: 'review.md', atCap: false }

function submitted(options: StubOptions) {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  const path = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, SPEC)
  const { runners } = stubRunners({ review: [CONVERGED, CONVERGED], ...options })
  submitDraft({ root, cwd: root, id: 'A2', runners, now: NOW })
  return root
}

const wait = (root: string, timeoutMs = 0) => waitForDecision({ root, id: 'A2', timeoutMs, sleep: () => {} }) as { result: string; feedback?: string; annotationCount?: number }

test('U7: approved', () => {
  const root = submitted({ result: { decision: 'approved' } })

  assert.equal(wait(root).result, 'approved')
})

test('U8: annotated возвращает замечания и не закрывает стадию', () => {
  const root = submitted({ result: { decision: 'annotated', feedback: 'Уточните раздел 2.', annotationCount: 2 } })

  const response = wait(root)

  assert.deepEqual([response.result, response.feedback, response.annotationCount], ['annotated', 'Уточните раздел 2.', 2])
  assert.equal(stageOf(readStateFile(root, 'A2'), 'spec')?.status, 'pending')
})

test('U9: dismissed не закрывает стадию', () => {
  const root = submitted({ result: { decision: 'dismissed' } })

  assert.equal(wait(root).result, 'dismissed')
  assert.equal(stageOf(readStateFile(root, 'A2'), 'spec')?.status, 'pending')
})

test('U10: «no feedback» не считается согласованием', () => {
  for (const result of [{ decision: 'annotated', feedback: 'User reviewed the document and has no feedback.', nothingToSend: true }, { decision: 'annotated', feedback: 'User reviewed the document and has no feedback.' }]) {
    const root = submitted({ result })

    const response = expectNeedsInput(waitForDecision({ root, id: 'A2', timeoutMs: 0, sleep: () => {} }))

    assert.match(response.question, /согласован/)
    assert.equal(stageOf(readStateFile(root, 'A2'), 'spec')?.status, 'pending')
  }
})

test('U11: пустой или повреждённый ответ даёт blocked', () => {
  for (const result of ['', '{ не json', '{"decision":"maybe"}']) {
    const root = submitted({ result })

    const response = expectBlocked(waitForDecision({ root, id: 'A2', timeoutMs: 0, sleep: () => {} }))

    assert.match(response.reason, /ответ Plannotator/i)
  }
})

test('U12: нет ответа до таймаута даёт pending, сессия остаётся', () => {
  const root = submitted({})

  const first = wait(root, 0)
  const second = wait(root, 0)

  assert.deepEqual([first.result, second.result], ['pending', 'pending'])
  assert.equal(readStateFile(root, 'A2').session?.status, 'open')
})

test('U13: wait без submit отклоняется', () => {
  const root = tempRoot()
  begin(root, 'A2')

  const response = expectBlocked(waitForDecision({ root, id: 'A2', timeoutMs: 0, sleep: () => {} }))

  assert.match(response.reason, /flow submit/)
})

test('старое решение не применяется после смены поколения сессии', () => {
  const root = submitted({})
  let replacement
  const response = waitForDecision({ root, id: 'A2', timeoutMs: 1000, sleep: () => {
    const state = readStateFile(root, 'A2')
    const session = state.session!
    writeFileSync(session.resultFile, JSON.stringify({ decision: 'approved' }))
    session.sessionId = 'другая-сессия'
    writeFileSync(join(root, 'tmp', 'flow', 'A2.json'), JSON.stringify(state))
    replacement = state
  } })
  assert.equal(response.result, 'blocked')
  assert.deepEqual(readStateFile(root, 'A2'), replacement)
})

test('две реальные сессии имеют разные пути для результата', () => {
  const root = submitted({ result: { decision: 'dismissed' } })
  const first = readStateFile(root, 'A2').session!
  assert.equal(wait(root).result, 'dismissed')
  const second = stubRunners({ review: [CONVERGED] })
  assert.equal(submitDraft({ root, cwd: root, id: 'A2', runners: second.runners, now: NOW }).result, 'pending')
  const next = readStateFile(root, 'A2').session!
  assert.notEqual(first.resultFile, next.resultFile)
  assert.notEqual(first.sessionId, next.sessionId)
  writeFileSync(first.resultFile, JSON.stringify({ decision: 'approved' }))
  assert.equal(wait(root).result, 'pending')
})

test('ожидающее решение сохраняется до восстановления согласованной спеки', () => {
  const root = tempRoot(); begin(root, 'A2'); closeThrough(root, 'A2', 'spec'); seedRules(root)
  const path = join(root, 'tmp', 'drafts', 'a2-test-plan.md')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '# Тест-план\n\n## R1 · Поведение\n\n**U1 · случай** [unit]\n- Дано: вход\n- Когда: вызов\n- Тогда: ответ\n- Ловит: сбой\n')
  const stub = stubRunners({ review: [CONVERGED], result: { decision: 'approved' } })
  assert.equal(submitDraft({ root, cwd: root, id: 'A2', runners: stub.runners, now: NOW }).result, 'pending')
  const spec = docPath(root, 'spec'); const original = readFileSync(spec)
  const before = readStateFile(root, 'A2'); rmSync(spec)
  assert.equal(wait(root).result, 'blocked')
  assert.deepEqual(readStateFile(root, 'A2'), before)
  writeFileSync(spec, original)
  assert.equal(wait(root).result, 'approved')
})

test('изменённое основание не подтверждает старый тест-план', () => {
  const root = tempRoot(); begin(root, 'A2'); closeThrough(root, 'A2', 'spec'); seedRules(root)
  const path = join(root, 'tmp', 'drafts', 'a2-test-plan.md')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '# Тест-план\n\n## R1 · Поведение\n\n**U1 · случай** [unit]\n- Дано: вход\n- Когда: вызов\n- Тогда: ответ\n- Ловит: сбой\n')
  const stub = stubRunners({ review: [CONVERGED], result: { decision: 'approved' } })
  assert.equal(submitDraft({ root, cwd: root, id: 'A2', runners: stub.runners, now: NOW }).result, 'pending')
  writeFileSync(docPath(root, 'spec'), 'изменённое основание')
  assert.equal(wait(root).result, 'blocked')
  assert.equal(stageOf(readStateFile(root, 'A2'), 'test-plan')?.status, 'pending')
})

test('drift до показа не препятствует approved и последующему sync', () => {
  const root = tempRoot(); begin(root, 'A2'); closeThrough(root, 'A2', 'spec'); seedRules(root)
  writeFileSync(docPath(root, 'spec'), 'правка до показа')
  assert.equal(getStatus({ root, id: 'A2' }).result, 'ok')
  const path = join(root, 'tmp', 'drafts', 'a2-test-plan.md')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '# Тест-план\n\n## R1 · Поведение\n\n**U1 · случай** [unit]\n- Дано: вход\n- Когда: вызов\n- Тогда: ответ\n- Ловит: сбой\n')
  const stub = stubRunners({ review: [CONVERGED], result: { decision: 'approved' } })
  assert.equal(submitDraft({ root, cwd: root, id: 'A2', runners: stub.runners, now: NOW }).result, 'pending')
  assert.equal(wait(root).result, 'approved')
  assert.equal(syncDrift({ root, id: 'A2' }).result, 'ok')
})

test('решение другой стадии не применяется', () => {
  const root = submitted({ result: { decision: 'approved' } })
  const statePath = join(root, 'tmp', 'flow', 'A2.json')
  const state = readStateFile(root, 'A2'); state.session!.stage = 'plan'
  writeFileSync(statePath, JSON.stringify(state))
  const before = readStateFile(root, 'A2')
  assert.equal(wait(root).result, 'blocked')
  assert.deepEqual(readStateFile(root, 'A2'), before)
  assert.equal(waitForDecision({ root, id: 'B2', timeoutMs: 0 }).result, 'blocked')
})

test('старая открытая сессия получает постоянный идентификатор', () => {
  const root = submitted({})
  const statePath = join(root, 'tmp', 'flow', 'A2.json')
  const state = readStateFile(root, 'A2'); delete state.session!.sessionId
  const resultFile = state.session!.resultFile
  writeFileSync(statePath, JSON.stringify(state))
  assert.equal(wait(root).result, 'pending')
  const migrated = readStateFile(root, 'A2').session!
  assert.ok(migrated.sessionId)
  assert.equal(migrated.resultFile, resultFile)
  assert.equal(wait(root).result, 'pending')
  assert.equal(readStateFile(root, 'A2').session!.sessionId, migrated.sessionId)
})

test('устаревший wait не портит новую сессию при drift', () => {
  const root = tempRoot(); begin(root, 'A2'); closeThrough(root, 'A2', 'spec'); seedRules(root)
  const path = join(root, 'tmp', 'drafts', 'a2-test-plan.md')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '# Тест-план\n\n## R1 · Поведение\n\n**U1 · случай** [unit]\n- Дано: вход\n- Когда: вызов\n- Тогда: ответ\n- Ловит: сбой\n')
  const stub = stubRunners({ review: [CONVERGED] })
  assert.equal(submitDraft({ root, cwd: root, id: 'A2', runners: stub.runners, now: NOW }).result, 'pending')
  const response = waitForDecision({ root, id: 'A2', timeoutMs: 1000, sleep: () => {
    const state = readStateFile(root, 'A2'); const session = state.session!
    writeFileSync(session.resultFile, JSON.stringify({ decision: 'approved' }))
    session.sessionId = 'новая-сессия'
    writeFileSync(join(root, 'tmp', 'flow', 'A2.json'), JSON.stringify(state))
    writeFileSync(docPath(root, 'spec'), 'изменённое основание')
  } })
  assert.equal(response.result, 'blocked')
  assert.equal(readStateFile(root, 'A2').session?.status, 'open')
})

test('изменённые target или показанная копия не принимают старое решение', () => {
  for (const change of ['target', 'path', 'hash'] as const) {
    const root = submitted({})
    const response = waitForDecision({ root, id: 'A2', timeoutMs: 1000, sleep: () => {
      const state = readStateFile(root, 'A2'); const session = state.session!
      writeFileSync(session.resultFile, JSON.stringify({ decision: 'approved' }))
      if (change === 'target') session.target = 'другая-цель'
      else session.reviewView = { path: change === 'path' ? 'другая-копия' : 'копия', hash: change === 'hash' ? 'другой-хеш' : 'хеш' }
      writeFileSync(join(root, 'tmp', 'flow', 'A2.json'), JSON.stringify(state))
    } })
    assert.equal(response.result, 'blocked')
    assert.equal(readStateFile(root, 'A2').session?.status, 'open')
  }
})
