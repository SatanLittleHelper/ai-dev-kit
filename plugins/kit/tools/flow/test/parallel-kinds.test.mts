import assert from 'node:assert/strict'
import { test } from 'node:test'
import { kindsOf, requiredKinds } from '../src/parallel/kinds.mts'
import { closeDoc, reachBranches, stateOf } from './parallel-support.mts'

const card = (id: string, tag: string): string => `**${id} · поведение**  [${tag}]\n- Дано: вход\n- Когда: вызов\n- Тогда: результат\n- Ловит: поломку\n`

test('unit-карточки дают только unit', () => {
  assert.deepEqual(kindsOf(`## R1 · Требование\n\n${card('U1', 'unit')}${card('U2', 'unit')}`), ['unit'])
})

test('карточка [e2e, скриншот] даёт screenshot и не даёт e2e', () => {
  assert.deepEqual(kindsOf(`## R1 · Требование\n\n${card('E1', 'e2e, скриншот')}`), ['screenshot'])
  assert.deepEqual(kindsOf(`## R1 · Требование\n\n${card('E1', 'e2e, скриншот')}${card('E2', 'e2e')}`), ['screenshot', 'e2e'])
})

test('карточки разных слоёв дают виды в порядке unit, screenshot, integration, e2e', () => {
  assert.deepEqual(kindsOf(`## R1 · Требование\n\n${card('E1', 'e2e')}${card('I1', 'integration')}${card('U1', 'unit')}`), ['unit', 'integration', 'e2e'])
})

test('тест-план без карточек даёт пустой набор', () => {
  assert.deepEqual(kindsOf('## R1 · Требование\n\nНе покрываем: Markdown-правило\n'), [])
})

test('requiredKinds: null до согласования тест-плана и набор по файлу после', () => {
  const { root, id } = reachBranches()
  assert.equal(requiredKinds(root, stateOf(root, id)), null)

  closeDoc(root, id, 'test-plan', `## R1 · Требование\n\n${card('U1', 'unit')}`)

  assert.deepEqual(requiredKinds(root, stateOf(root, id)), ['unit'])
})
