import assert from 'node:assert/strict'
import { test } from 'node:test'
import { invalidateOn, recordBranchResult, requestContract, revalidate, startBranches } from '../src/parallel/branches.mts'
import { currentVersions } from '../src/parallel/versions.mts'
import { closeDoc, reachBranches, stateOf } from './parallel-support.mts'

const ready = () => {
  const { root, id } = reachBranches()
  closeDoc(root, id, 'test-plan')
  const state = stateOf(root, id)
  startBranches(state)
  recordBranchResult(state, 'implement', 'impl-1')
  recordBranchResult(state, 'tests', 'tests-1')
  state.parallel!.run = { id: 'run-1', versions: currentVersions(state), entries: [], finished: true, valid: true }
  return state
}

test('U1: незаданный контракт останавливает только зависящую ветку', () => {
  const state = ready()
  requestContract(state, 'tests', 'формат ответа ошибки не определён')

  assert.equal(state.parallel!.branches.tests.status, 'stopped')
  assert.match(state.parallel!.branches.tests.reason!, /контракт не определён/)
  assert.equal(state.parallel!.branches.implement.status, 'done')
})

test('U12: результат ветки действителен только для своих версий', () => {
  const state = ready()
  assert.equal(state.parallel!.branches.tests.result!.valid, true)

  invalidateOn(state, 'testPlan')
  assert.equal(state.parallel!.branches.tests.result!.valid, false)
  assert.equal(state.parallel!.branches.tests.result!.id, 'tests-1')
})

test('U13: изменение основания останавливает обе ветки и обесценивает всё зависимое', () => {
  const state = ready()
  invalidateOn(state, 'spec')

  assert.deepEqual(['implement', 'tests'].map(name => state.parallel!.branches[name as 'implement'].status), ['stopped', 'stopped'])
  assert.equal(state.parallel!.branches.implement.result!.valid, false)
  assert.equal(state.parallel!.branches.tests.result!.valid, false)
  assert.equal(state.parallel!.run!.valid, false)
})

test('U14: изменение тест-плана останавливает только ветку тестирования и прогон', () => {
  const state = ready()
  invalidateOn(state, 'testPlan')

  assert.equal(state.parallel!.branches.tests.status, 'stopped')
  assert.equal(state.parallel!.branches.tests.result!.valid, false)
  assert.equal(state.parallel!.run!.valid, false)
  assert.equal(state.parallel!.branches.implement.status, 'done')
  assert.equal(state.parallel!.branches.implement.result!.valid, true)
})

test('U15: изменение плана реализации симметрично', () => {
  const state = ready()
  invalidateOn(state, 'plan')

  assert.equal(state.parallel!.branches.implement.status, 'stopped')
  assert.equal(state.parallel!.branches.implement.result!.valid, false)
  assert.equal(state.parallel!.run!.valid, false)
  assert.equal(state.parallel!.branches.tests.result!.valid, true)
})

test('I9: после смены основания результат действителен только после повторной проверки', () => {
  const state = ready()
  invalidateOn(state, 'spec')
  assert.equal(state.parallel!.branches.implement.result!.valid, false)

  assert.equal(revalidate(state, 'implement', { checkedAgainst: { ...currentVersions(state), spec: 'иная' } }).ok, false)
  assert.equal(state.parallel!.branches.implement.result!.valid, false)
  assert.equal(revalidate(state, 'implement', { checkedAgainst: currentVersions(state) }).ok, true)
  assert.equal(state.parallel!.branches.implement.result!.valid, true)
})
