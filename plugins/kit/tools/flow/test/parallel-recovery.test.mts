import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { recordBranchResult, startBranches } from '../src/parallel/branches.mts'
import { beginRun, finishRun, runVerdict } from '../src/parallel/merged-run.mts'
import { getStatus } from '../src/flow.mts'
import { recordBase, sealArtifact } from '../src/parallel/recovery.mts'
import { writeState } from '../src/store.mts'
import { closeDoc, reachBranches, stateOf } from './parallel-support.mts'

// Состояние с результатами обеих веток, их артефактами, базовой ревизией и общим прогоном; записано через writeState.
const prepared = () => {
  const { root, id } = reachBranches()
  closeDoc(root, id, 'test-plan')
  const state = stateOf(root, id)
  startBranches(state)
  recordBase(state, 'abc123')
  mkdirSync(`${root}/tmp/flow/${id}`, { recursive: true })
  for (const branch of ['implement', 'tests'] as const) {
    writeFileSync(`${root}/tmp/flow/${id}/${branch}.md`, `итог ${branch}`)
    recordBranchResult(state, branch, `${branch}-1`)
    sealArtifact(root, state, branch, `tmp/flow/${id}/${branch}.md`)
  }
  beginRun(state, 'run-1', 'merged-abc')
  finishRun(state)
  writeState(root, state)
  return { root, id }
}

test('I12: незавершённое объединение не засчитывается и пересобирается из веток новым прогоном', () => {
  const { root, id } = prepared()
  const state = stateOf(root, id)
  state.parallel!.run!.finished = false
  writeState(root, state)

  const status = getStatus({ root, id })
  assert.match(JSON.stringify(status), /не завершён/)
  assert.equal(runVerdict(stateOf(root, id), ['unit']).success, false)
  assert.equal(stateOf(root, id).parallel!.branches.implement.result!.valid, true)

  const fresh = stateOf(root, id)
  beginRun(fresh, 'run-2', 'merged-def')
  assert.equal(fresh.parallel!.run!.id, 'run-2')
})

test('I13: повреждённый или несоответствующий версии артефакт обнаруживается при восстановлении', () => {
  const { root, id } = prepared()
  writeFileSync(`${root}/tmp/flow/${id}/implement.md`, 'изменено вне flow')
  const state = stateOf(root, id)
  state.parallel!.branches.tests.result!.versions.spec = 'прежняя-версия'
  writeState(root, state)

  const response = getStatus({ root, id })
  assert.match(JSON.stringify(response), /implement/)
  assert.equal(stateOf(root, id).parallel!.branches.implement.result!.valid, false)
  assert.equal(stateOf(root, id).parallel!.branches.tests.result!.valid, false)
})

test('I14: восстановление сохраняет базовую ревизию и идентификаторы результатов обеих веток и прогона', () => {
  const { root, id } = prepared()
  getStatus({ root, id })

  const parallel = stateOf(root, id).parallel!
  assert.equal(parallel.baseRevision, 'abc123')
  assert.deepEqual([parallel.branches.implement.result!.id, parallel.branches.tests.result!.id, parallel.run!.id], ['implement-1', 'tests-1', 'run-1'])
})
