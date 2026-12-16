import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mock } from 'node:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getStatus, closeStage } from '../src/flow.mts'
import { syncDrift } from '../src/drift.mts'
import { submitDraft } from '../src/submit.mts'
import { doneStage } from '../src/done.mts'
import { stubRunners } from './runners-support.mts'
import { nextPackage } from '../src/next.mts'
import { validateDraft } from '../src/validate.mts'
import { guard } from '../src/guard.mts'
import { begin, closeThrough, docPath, expectBlocked, expectOk, readStateFile, stageOf, tempRoot, writeDoc } from './support.mts'

const FROM_SPEC = ['spec', 'test-plan', 'plan', 'implement', 'simplify', 'check', 'local-test', 'review', 'pr']

test('завершённая задача с отсутствующей спекой обнаруживается без --task', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'pr')
  rmSync(docPath(root, 'spec'))
  const response = expectBlocked(getStatus({ root }))
  assert.equal(response.kind, 'unavailable')
  assert.match(response.reason, /spec/)
})

test('занятый lock не позволяет статусу записать расхождение', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'plan')
  writeFileSync(docPath(root, 'spec'), 'изменённый документ')
  const before = readStateFile(root, 'A1')
  mkdirSync(join(root, 'tmp', 'flow', 'A1.json.lock'))
  assert.equal(getStatus({ root, id: 'A1' }).result, 'blocked')
  assert.equal(nextPackage({ root, id: 'A1', now: new Date() }).result, 'blocked')
  assert.equal(validateDraft({ root, id: 'A1' }).result, 'blocked')
  assert.equal(guard({ root, event: 'push', branch: 'task-a1' }).decision, 'deny')
  assert.deepEqual(readStateFile(root, 'A1'), before)
})

test('исчезновение после проверки не сбрасывает согласование', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'plan')
  const before = readStateFile(root, 'A1'); const file = docPath(root, 'spec')
  const original = fs.readFileSync
  const mocked = mock.method(fs, 'readFileSync', (path, ...args) => {
    const result = original(path, ...args)
    if (path === file) rmSync(file)
    return result
  })
  try {
    assert.equal(getStatus({ root, id: 'A1' }).result, 'blocked')
    assert.deepEqual(readStateFile(root, 'A1'), before)
  } finally { mocked.mock.restore() }
})

test('ошибка чтения не удаляет согласование', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'plan')
  const before = readStateFile(root, 'A1'); const file = docPath(root, 'spec')
  const original = fs.readFileSync
  const mocked = mock.method(fs, 'readFileSync', (path, ...args) => {
    if (path === file) throw Object.assign(new Error('нет доступа'), { code: 'EACCES' })
    return original(path, ...args)
  })
  try {
    const response = getStatus({ root, id: 'A1' })
    assert.equal(response.result, 'blocked')
    if (response.result === 'blocked') assert.match(response.reason, /ошибка доступа/)
    assert.deepEqual(readStateFile(root, 'A1'), before)
  } finally { mocked.mock.restore() }
})

test('недоступная спека сохраняет согласования и восстановление', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'plan')
  const before = readStateFile(root, 'A1'); rmSync(docPath(root, 'spec'))
  const first = expectBlocked(getStatus({ root, id: 'A1' }))
  assert.match(first.reason, /spec/)
  const stub = stubRunners()
  assert.match(expectBlocked(submitDraft({ root, cwd: root, id: 'A1', runners: stub.runners, now: new Date() })).reason, /spec/)
  assert.match(expectBlocked(doneStage({ root, cwd: root, id: 'A1', stage: 'implement', evidence: 'result.md' })).reason, /spec/)
  assert.equal(stub.calls.review.length, 0)
  assert.deepEqual(readStateFile(root, 'A1'), before)
  writeFileSync(docPath(root, 'spec'), 'черновик')
  assert.equal(expectOk(getStatus({ root, id: 'A1' })).current, 'implement')
  assert.deepEqual(readStateFile(root, 'A1'), before)
})

test('U21: изменённый восстановленный документ требует sync после согласования текущей стадии', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'test-plan')
  rmSync(docPath(root, 'spec')); expectBlocked(getStatus({ root, id: 'A1' }))
  writeFileSync(docPath(root, 'spec'), 'правка спеки'); expectOk(getStatus({ root, id: 'A1' }))
  expectBlocked(syncDrift({ root, id: 'A1' }))
  expectOk(closeStage({ root, id: 'A1', stage: 'plan', evidence: writeDoc(root, 'plan') }))
  assert.equal(expectOk(syncDrift({ root, id: 'A1' })).drift, undefined)
})

for (const [id, file] of [['U24', 'plan'], ['U25', 'test-plan']] as const) {
  test(`${id}: до review отсутствующий документ блокирует без изменения состояния`, () => {
    const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'plan')
    const before = readStateFile(root, 'A1'); rmSync(docPath(root, file))
    assert.match(expectBlocked(getStatus({ root, id: 'A1' })).reason, new RegExp(file))
    assert.deepEqual(readStateFile(root, 'A1'), before)
  })
}

test('U25a: изменённый документ не сбрасывает стадии, а записывается как расхождение', () => {
  const root = tempRoot()
  begin(root)
  closeThrough(root, 'A1', 'plan')
  writeFileSync(docPath(root, 'spec'), 'правка')

  const response = expectOk(getStatus({ root, id: 'A1' }))

  assert.equal(response.reset, undefined)
  assert.equal(response.current, 'implement')
  assert.deepEqual(response.drift, [{ stage: 'spec', file: docPath(root, 'spec') }])
  assert.equal(stageOf(readStateFile(root, 'A1'), 'spec')?.status, 'done')
})

test('U26: неизменённый документ ничего не сбрасывает', () => {
  const root = tempRoot()
  begin(root)
  closeThrough(root, 'A1', 'test-plan')

  const first = expectOk(getStatus({ root, id: 'A1' }))
  const second = expectOk(getStatus({ root, id: 'A1' }))

  assert.deepEqual(first, second)
  assert.equal(first.reset, undefined)
  assert.equal(stageOf(readStateFile(root, 'A1'), 'test-plan')?.status, 'done')
})

test('U29: изменение позднего документа не трогает ранние стадии и не сбрасывает ничего', () => {
  const root = tempRoot()
  begin(root)
  closeThrough(root, 'A1', 'plan')
  const before = readStateFile(root, 'A1')
  writeFileSync(docPath(root, 'plan'), 'правка плана')

  const response = expectOk(getStatus({ root, id: 'A1' }))

  const after = readStateFile(root, 'A1')
  assert.deepEqual(stageOf(after, 'spec'), stageOf(before, 'spec'))
  assert.deepEqual(stageOf(after, 'test-plan'), stageOf(before, 'test-plan'))
  assert.equal(response.reset, undefined)
  assert.equal(response.current, 'implement')
  assert.deepEqual(response.drift, [{ stage: 'plan', file: docPath(root, 'plan') }])
})

