import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startTask } from '../src/flow.mts'
import { seedRules } from './rules-support.mts'
import { expectAgentPackage, expectBlocked, expectNeedsInput, expectOk, expectPackage, reach, tempRoot } from './support.mts'
import { asWith, FIXTURE, freshTask, hasDelegation, normalTask, skipAs, unavailableOf, writeConfig } from './subagent-support.mts'

const fixtureNext = (root: string, agent: string, method?: string) => asWith(root, agent, { capabilities: FIXTURE, ...(method ? { method } : {}) })

const assertLegacy = (response: ReturnType<typeof fixtureNext>, label: string) => {
  assert.equal(response.result, 'ok', label)
  assert.equal(hasDelegation(response), false, label)
  assert.equal(unavailableOf(response), undefined, label)
}

test('E2 U7: sidecar-implement не делегируется агенту с признаком false', () => {
  const response = fixtureNext(normalTask('plan'), 'partial', 'sidecar-implement')

  assert.equal(expectAgentPackage(response).agentPackage.stage, 'implement')
  assert.equal(hasDelegation(response), false)
  assert.match(unavailableOf(response) ?? '', /метод sidecar-implement не делегируется/)
})

test('E2 U8: sidecar-implement делегируется агенту с признаком true', () => {
  assert.equal(hasDelegation(fixtureNext(normalTask('plan'), 'resumable', 'sidecar-implement')), true)
})

test('E2 U9: другой метод агента с отказом sidecar-implement делегируется', () => {
  const response = fixtureNext(normalTask('plan'), 'partial', 'inline')

  assert.equal(hasDelegation(response), true)
  assert.equal(unavailableOf(response), undefined)
})

test('E2 U11: неделегируемая стадия и маршрут quick дают прежний ответ без чтения ключа', () => {
  const spec = freshTask()
  writeConfig(spec, { flow: { subagents: 'строка' } })
  assertLegacy(fixtureNext(spec, 'resumable'), 'spec')

  const quick = tempRoot()
  seedRules(quick)
  expectOk(startTask({ root: quick, id: 'Q-1', noTracker: true, type: 'quick', reason: 'правка в одну строку, пользователь согласен' }))
  writeConfig(quick, { flow: { subagents: 'строка' } })
  const response = fixtureNext(quick, 'resumable')
  assert.equal(expectAgentPackage(response).agentPackage.stage, 'implement')
  assertLegacy(response, 'quick')
})

test('E2 U12: implement до выбора метода сохраняет needs-input', () => {
  const response = expectNeedsInput(fixtureNext(normalTask('plan'), 'resumable'))

  assert.match(response.question, /flow next --method/)
  assert.equal('subagentTask' in response, false)
  assert.equal('subagentsUnavailable' in response, false)
})

test('E2 U13: implement без зарегистрированного плана даёт прежний ответ без причины', () => {
  const root = normalTask('test-plan')
  skipAs(root, 'plan', 'решение пользователя')

  const response = fixtureNext(root, 'refused', 'inline')

  assert.equal(expectAgentPackage(response).agentPackage.stage, 'implement')
  assertLegacy(response, 'implement без плана')
})

test('E2 U14: plan без зарегистрированной спеки даёт прежний ответ без причины', () => {
  const root = freshTask()
  skipAs(root, 'spec', 'решение пользователя')

  const response = fixtureNext(root, 'refused')

  assert.equal(expectPackage(response).stage, 'test-plan')
  assertLegacy(response, 'без спеки')
})

test('E2 U15: неподдерживаемый агент на делегируемой стадии получает прежний пакет и причину', () => {
  const response = fixtureNext(normalTask('test-plan'), 'refused')

  assert.equal(expectPackage(response).stage, 'plan')
  assert.equal(hasDelegation(response), false)
  assert.match(unavailableOf(response) ?? '', /^условие 2:/)
})

test('E2 U16: неподдерживаемый агент на неделегируемой стадии без причины', () => {
  const root = freshTask()
  reach(root, 'E1', 'check')

  assertLegacy(fixtureNext(root, 'refused'), 'check')
})

test('E2 U17: неподдерживаемый агент не читает ключ', () => {
  for (const value of [false, 'строка']) {
    const root = normalTask('spec')
    writeConfig(root, { flow: { subagents: value } })

    const response = fixtureNext(root, 'refused')

    assert.equal(expectPackage(response).stage, 'test-plan', String(value))
    assert.ok(unavailableOf(response), String(value))
  }
})

test('E2 U18: агент без записи в таблице', () => {
  const response = asWith(normalTask('spec'), 'unknown-agent', { capabilities: FIXTURE })

  assert.equal(hasDelegation(response), false)
  assert.match(unavailableOf(response) ?? '', /агент не описан в таблице/)
})

test('E2 U19: поддерживаемый агент, ключ строка: blocked', () => {
  const root = normalTask('spec')
  writeConfig(root, { flow: { subagents: 'строка' } })

  assert.match(expectBlocked(fixtureNext(root, 'resumable')).reason, /flow\.subagents/)
})

test('E2 U20: поддерживаемый агент, ключ false: прежний ответ без причины', () => {
  const root = normalTask('spec')
  writeConfig(root, { flow: { subagents: false } })

  assertLegacy(fixtureNext(root, 'resumable'), 'false')
})

test('E2 U37: отсутствие ключа включает делегирование поддерживаемого агента', () => {
  const root = normalTask('spec')
  writeConfig(root, { documents: {} })

  assert.equal(hasDelegation(fixtureNext(root, 'oneshot')), true)
})

test('E2 U38: локальный файл побеждает проектный в обе стороны', () => {
  const off = normalTask('spec')
  writeConfig(off, { flow: { subagents: true } })
  writeConfig(off, { flow: { subagents: false } }, 'dev-conventions.local.json')
  assert.equal(hasDelegation(fixtureNext(off, 'resumable')), false)

  const on = normalTask('spec')
  writeConfig(on, { flow: { subagents: false } })
  writeConfig(on, { flow: { subagents: true } }, 'dev-conventions.local.json')
  assert.equal(hasDelegation(fixtureNext(on, 'resumable')), true)
})

test('E2 U39: строка вместо булева: поддерживаемому blocked, неподдерживаемому причина', () => {
  const supported = normalTask('spec')
  writeConfig(supported, { flow: { subagents: 'false' } })
  expectBlocked(fixtureNext(supported, 'resumable'))

  const refused = normalTask('spec')
  writeConfig(refused, { flow: { subagents: 'false' } })
  assert.ok(unavailableOf(fixtureNext(refused, 'refused')))
})
