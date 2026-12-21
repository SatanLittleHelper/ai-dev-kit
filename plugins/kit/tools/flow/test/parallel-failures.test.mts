import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyFailure, markFixed } from '../src/parallel/failures.mts'
import { beginRun, executeEntry, finishRun, runVerdict } from '../src/parallel/merged-run.mts'
import { reachBranches, stateOf } from './parallel-support.mts'

const KINDS = ['unit', 'screenshot', 'integration', 'e2e'] as const

test('U8: причина сбоя определяет получателя исправления', () => {
  assert.deepEqual(['implementation', 'test', 'infrastructure', 'ambiguity'].map(classifyFailure), ['implement', 'tests', 'none', 'spec'])
})

test('I7: после исправления затронутая проверка выполняется повторно и её результат записан', () => {
  const { root, id } = reachBranches()
  const state = stateOf(root, id)
  beginRun(state, 'run-1', 'merged-abc')
  executeEntry(state, { kind: 'unit', command: 'run unit' }, () => ({ code: 1 }), '.')
  finishRun(state)

  markFixed(state, 'unit')
  assert.equal(runVerdict(state, [...KINDS]).success, false)
  assert.deepEqual(state.parallel!.rerun, ['unit'])

  executeEntry(state, { kind: 'unit', command: 'run unit' }, () => ({ code: 0 }), '.')
  assert.deepEqual(state.parallel!.rerun, [])
  assert.equal(state.parallel!.run!.entries.at(-1)!.outcome, 'passed')
  assert.equal(state.parallel!.run!.valid, false)

  beginRun(state, 'run-2', 'merged-def')
  for (const kind of ['unit', 'screenshot', 'integration', 'e2e'] as const) executeEntry(state, { kind, command: `run ${kind}` }, () => ({ code: 0 }), '.')
  finishRun(state)
  assert.equal(runVerdict(state, [...KINDS]).success, true)
})
