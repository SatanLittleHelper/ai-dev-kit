import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { doneStage } from '../src/done.mts'
import { invalidateOn } from '../src/parallel/branches.mts'
import { beginRun, executeEntry, finishRun, runVerdict } from '../src/parallel/merged-run.mts'
import type { RunKind } from '../src/parallel/types.mts'
import { expectBlocked } from './support.mts'
import { closeAgent, closeDoc, reachBranches, stateOf } from './parallel-support.mts'

const KINDS: RunKind[] = ['unit', 'screenshot', 'integration', 'e2e']
const exec = (outcomes: Partial<Record<RunKind, number>> = {}) => (command: string) => ({ code: outcomes[command.replace('run ', '') as RunKind] ?? 0 })

const complete = (state: ReturnType<typeof stateOf>, outcomes: Partial<Record<RunKind, number>> = {}) => {
  beginRun(state, 'run-1', 'merged-abc')
  for (const kind of KINDS) executeEntry(state, { kind, command: `run ${kind}` }, exec(outcomes), '.')
  finishRun(state)
}

test('I4: прогон запускает команды сам и фиксирует результат и объединённое состояние', () => {
  const { root, id } = reachBranches()
  const state = stateOf(root, id)
  complete(state)

  const run = state.parallel!.run!
  assert.equal(run.state, 'merged-abc')
  assert.deepEqual(run.entries.map(entry => [entry.kind, entry.command, entry.outcome]), KINDS.map(kind => [kind, `run ${kind}`, 'passed']))
  assert.equal(runVerdict(state, KINDS).success, true)
})

test('U5: пропущенные тесты при остальных успешных проверках не успех', () => {
  const { root, id } = reachBranches()
  const state = stateOf(root, id)
  beginRun(state, 'run-1', 'merged-abc')
  for (const kind of KINDS) executeEntry(state, kind === 'unit' ? { kind, command: 'run unit', skip: 'тесты отключены' } : { kind, command: `run ${kind}` }, exec(), '.')
  finishRun(state)

  assert.equal(runVerdict(state, KINDS).success, false)
})

test('U6: ошибка инфраструктуры без пропусков не успех', () => {
  const { root, id } = reachBranches()
  const state = stateOf(root, id)
  beginRun(state, 'run-1', 'merged-abc')
  for (const kind of KINDS) executeEntry(state, kind === 'e2e' ? { kind, command: 'run e2e', unavailable: 'окружение не поднято' } : { kind, command: `run ${kind}` }, exec(), '.')
  finishRun(state)

  assert.equal(runVerdict(state, KINDS).success, false)
})

test('U7: причина невозможности запуска сохраняется вместе с результатом', () => {
  const { root, id } = reachBranches()
  const state = stateOf(root, id)
  beginRun(state, 'run-1', 'merged-abc')
  executeEntry(state, { kind: 'e2e', command: 'run e2e', unavailable: 'нет браузера' }, exec(), '.')
  finishRun(state)

  assert.equal(state.parallel!.run!.entries[0].reason, 'нет браузера')
  assert.match(runVerdict(state, KINDS).problems.join(' '), /нет браузера/)
})

test('I5: изменение ветки обесценивает завершённый прогон', () => {
  const { root, id } = reachBranches()
  const state = stateOf(root, id)
  complete(state)
  invalidateOn(state, 'plan')

  assert.equal(runVerdict(state, KINDS).success, false)
})

test('I6: незавершённый и незафиксированный прогон не засчитывается, merge не закрывается', async () => {
  const { root, id } = reachBranches()
  closeDoc(root, id, 'test-plan')
  closeAgent(root, id, 'implement')
  closeAgent(root, id, 'tests')
  const state = stateOf(root, id)
  beginRun(state, 'run-1', 'merged-abc')
  for (const kind of KINDS) executeEntry(state, { kind, command: `run ${kind}` }, exec(), '.')
  assert.equal(runVerdict(state, KINDS).success, false)

  finishRun(state)
  assert.equal(runVerdict(state, KINDS, 'merged-abc').success, true)
  assert.equal(runVerdict(state, KINDS, 'merged-changed').success, false)
  state.parallel!.run!.state = undefined
  assert.equal(runVerdict(state, KINDS).success, false)

  writeFileSync(`${root}/tmp/flow/${id}.json`, JSON.stringify(state))
  writeFileSync(`${root}/tmp/flow/${id}/merge.md`, 'прогон')
  assert.match(expectBlocked(doneStage({ root, cwd: root, id, stage: 'merge', evidence: `tmp/flow/${id}/merge.md` })).reason, /прогон/)
})

test('единственный требуемый вид unit: прогон успешен при одной записи unit', () => {
  const { root, id } = reachBranches()
  const state = stateOf(root, id)
  beginRun(state, 'run-1', 'merged-abc')
  executeEntry(state, { kind: 'unit', command: 'run unit' }, exec(), '.')
  finishRun(state)

  assert.equal(runVerdict(state, ['unit']).success, true)
  assert.match(runVerdict(state, ['unit', 'screenshot']).problems.join(' '), /Нет результата для screenshot/)
})

test('нет распознанных видов в тест-плане (нераспознанные теги карточек): прогон без записей не засчитывается', () => {
  const { root, id } = reachBranches()
  const state = stateOf(root, id)
  beginRun(state, 'run-1', 'merged-abc')
  finishRun(state)

  assert.equal(runVerdict(state, []).success, false)
  assert.match(runVerdict(state, []).problems.join(' '), /нет распознанных видов/)
})

test('набор требуемых видов неизвестен: вердикт неуспешен с пояснением', () => {
  const { root, id } = reachBranches()
  const state = stateOf(root, id)
  beginRun(state, 'run-1', 'merged-abc')
  finishRun(state)

  assert.equal(runVerdict(state, null).success, false)
  assert.match(runVerdict(state, null).problems.join(' '), /Нет согласованного тест-плана/)
})
