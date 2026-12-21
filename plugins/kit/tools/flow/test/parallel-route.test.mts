import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BUG_STAGE_NAMES, QUICK_STAGE_NAMES, STAGE_NAMES, stageNamesFor } from '../src/stages.mts'
import { closeStage, getStatus, skipStage, startTask } from '../src/flow.mts'
import { nextPackage } from '../src/next.mts'
import { activeStages } from '../src/parallel/route.mts'
import { begin, closeThrough, docPath, expectBlocked, expectOk, readStateFile, seed, tempRoot } from './support.mts'
import { closeAgent, closeDoc, reachBranches, startParallel, stateOf } from './parallel-support.mts'
import { writeFileSync } from 'node:fs'

const NOW = new Date(2026, 11, 17)

test('U9: quick и bug сохраняют прежние стадии и не получают маршрут parallel', () => {
  assert.deepEqual(stageNamesFor('quick'), [...QUICK_STAGE_NAMES])
  assert.deepEqual(stageNamesFor('bug'), [...BUG_STAGE_NAMES])
  for (const type of ['quick', 'bug']) {
    const root = tempRoot()
    expectOk(startTask({ root, id: 'Q1', noTracker: true, type, reason: 'простая правка, пользователь согласен' }))
    assert.equal(readStateFile(root, 'Q1').route, undefined)
  }
})

test('I8: задача, начатая по прежней модели, остаётся на прежних стадиях', () => {
  const root = tempRoot()
  seed(root, 'A1')
  closeThrough(root, 'A1', 'plan')

  const status = expectOk(getStatus({ root, id: 'A1' }))
  assert.deepEqual(status.stages.map(stage => stage.name), [...STAGE_NAMES])
  assert.equal(status.current, 'implement')
  assert.equal(readStateFile(root, 'A1').route, undefined)
})

test('U10: объединённый план отклоняется при отдельной тестовой ветке', () => {
  const { root, id } = reachBranches()
  const response = expectBlocked(skipStage({ root, id, stage: 'test-plan', reason: 'combined: один пункт плана' }))
  assert.match(response.reason, /отдельн|независим/)
})

test('U2: ветки открываются вместе после плана; неактуальная спека не даёт пакет', () => {
  const { root, id } = startParallel()
  closeDoc(root, id, 'spec')
  assert.deepEqual(activeStages(stateOf(root, id)), ['plan'])

  closeDoc(root, id, 'plan')
  assert.deepEqual(activeStages(stateOf(root, id)), ['implement', 'test-plan'])

  writeFileSync(docPath(root, 'spec'), 'изменено после согласования плана')
  assert.match(expectBlocked(nextPackage({ root, id, now: NOW, stage: 'test-plan', agent: 'claude' })).reason, /flow sync/)
})

test('U3: стадия tests ждёт согласованного тест-плана, реализация не блокируется', () => {
  const { root, id } = reachBranches()
  assert.match(expectBlocked(closeStage({ root, id, stage: 'tests', evidence: 'x' })).reason, /test-plan/)
  assert.equal(activeStages(stateOf(root, id)).includes('implement'), true)

  closeDoc(root, id, 'test-plan')
  assert.deepEqual(activeStages(stateOf(root, id)), ['implement', 'tests'])
})

test('I1: стадия merge открывается только когда закрыты обе ветки и оба плана', () => {
  const { root, id } = reachBranches()
  closeAgent(root, id, 'implement')
  assert.match(expectBlocked(closeStage({ root, id, stage: 'merge', evidence: 'x' })).reason, /tests/)

  closeDoc(root, id, 'test-plan')
  assert.deepEqual(activeStages(stateOf(root, id)), ['tests'])
  closeAgent(root, id, 'tests')
  assert.deepEqual(activeStages(stateOf(root, id)), ['merge'])
})

test('flow skip tests на параллельном маршруте отказывает с подсказкой; combined не ссылается на «неприменимы»', () => {
  const { root, id } = reachBranches()

  const combined = expectBlocked(skipStage({ root, id, stage: 'test-plan', reason: 'combined: один пункт плана' }))
  closeDoc(root, id, 'test-plan')

  const skipTests = expectBlocked(skipStage({ root, id, stage: 'tests', reason: 'нет новых тестов' }))

  assert.match(combined.reason, /карточк/)
  assert.doesNotMatch(combined.reason, /неприменим/)
  assert.match(skipTests.reason, /flow done tests/)
})

test('на линейном маршруте flow skip tests отвечает как раньше: стадии нет', () => {
  const root = tempRoot()
  begin(root)

  assert.match(expectBlocked(skipStage({ root, id: 'A1', stage: 'tests', reason: 'нет' })).reason, /tests/)
})
