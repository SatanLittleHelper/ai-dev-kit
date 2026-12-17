import { AGENT_CAPABILITIES } from '../src/agent-capabilities.mts'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { closeStage, startTask } from '../src/flow.mts'
import { instructionsFor } from '../src/instructions.mts'
import { agentPackage } from '../src/stage-work.mts'
import { seedRules } from './rules-support.mts'
import { expectAgentPackage, expectBlocked, expectNeedsInput, expectPackage, reach, tempRoot, expectOk } from './support.mts'
import { asAgent, bugTask, freshTask, hasDelegation, normalTask, skipAs, taskText, writeConfig } from './subagent-support.mts'

test('U1: test-plan: поле есть при согласованной спеке', () => {
  const root = normalTask('spec')

  const response = expectPackage(asAgent(root, 'claude'))

  assert.equal(response.stage, 'test-plan')
  assert.equal(typeof response.package.subagentTask, 'string')
  assert.ok((response.package.mainAgentInstructions ?? []).length > 0)
})

test('U2: plan с отдельным тест-планом: источники — спека и тест-план', () => {
  const root = normalTask('test-plan')

  const task = taskText(asAgent(root, 'claude'))

  assert.ok(task.includes(join(root, 'docs', 'spec.md')))
  assert.ok(task.includes(join(root, 'docs', 'test-plan.md')))
})

test('U3: plan с объединённым тест-планом: источник — только спека', () => {
  const root = normalTask('spec')
  skipAs(root, 'test-plan', 'combined: одна задача')

  const task = taskText(asAgent(root, 'claude'))

  assert.ok(task.includes(join(root, 'docs', 'spec.md')))
  assert.equal(task.includes('test-plan.md'), false)
})

test('U4: plan при testPlan.mode = none: источник — только спека', () => {
  const root = normalTask('spec')
  skipAs(root, 'test-plan', 'решение пользователя')

  const task = taskText(asAgent(root, 'claude'))

  assert.ok(task.includes(join(root, 'docs', 'spec.md')))
  assert.equal(task.includes('test-plan.md'), false)
})

test('U5: plan на маршруте бага: источник — диагноз, спеки нет', () => {
  const root = bugTask('diagnosis')

  const task = taskText(asAgent(root, 'claude'))

  assert.ok(task.includes(join(root, 'docs', 'diagnosis.md')))
  assert.equal(task.includes('spec.md'), false)
})

test('U6: implement методом inline с планом: поле есть', () => {
  const root = normalTask('plan')

  const response = expectAgentPackage(asAgent(root, 'claude', 'inline'))

  assert.ok(response.agentPackage.subagentTask?.includes(join(root, 'docs', 'plan.md')))
  assert.ok(response.agentPackage.subagentTask?.includes(join(root, 'docs', 'test-plan.md')))
})

test('U7: implement методом sidecar-implement: поле есть', () => {
  const root = normalTask('plan')

  const response = expectAgentPackage(asAgent(root, 'claude', 'sidecar-implement'))

  assert.equal(typeof response.agentPackage.subagentTask, 'string')
})

test('U8: implement методом subagent-driven-development: поля нет', () => {
  const root = normalTask('plan')

  const response = asAgent(root, 'claude', 'subagent-driven-development')

  assert.equal(expectAgentPackage(response).agentPackage.method, 'subagent-driven-development')
  assert.equal(hasDelegation(response), false)
})

test('U9: implement до выбора метода: прежний needs-input', () => {
  const root = normalTask('plan')

  const response = expectNeedsInput(asAgent(root, 'claude'))

  assert.match(response.question, /flow next --method/)
  assert.equal('subagentTask' in response, false)
})

test('U10: implement на маршруте quick: поля нет', () => {
  const root = tempRoot()
  seedRules(root)
  expectOk(startTask({ root, id: 'Q-1', noTracker: true, type: 'quick', reason: 'правка в одну строку, пользователь согласен' }))

  const response = asAgent(root, 'claude')

  assert.equal(expectAgentPackage(response).stage, 'implement')
  assert.equal(hasDelegation(response), false)
})

test('U11: implement без зарегистрированного плана: поля нет', () => {
  const root = normalTask('test-plan')
  skipAs(root, 'plan', 'решение пользователя')

  const response = asAgent(root, 'claude', 'inline')

  assert.equal(expectAgentPackage(response).stage, 'implement')
  assert.equal(hasDelegation(response), false)
})

test('U12: обязательный источник не зарегистрирован: стадия остаётся у основного агента', () => {
  const root = freshTask()
  skipAs(root, 'spec', 'решение пользователя')

  const response = asAgent(root, 'claude')

  assert.equal(expectPackage(response).stage, 'test-plan')
  assert.equal(hasDelegation(response), false)
})

test('U13: неделегируемые стадии: поля нет', () => {
  for (const stage of ['spec', 'simplify', 'check', 'local-test', 'review', 'pr'] as const) {
    const root = freshTask()
    reach(root, 'E1', stage)

    assert.equal(hasDelegation(asAgent(root, 'claude')), false, stage)
  }
  const diagnosis = tempRoot()
  seedRules(diagnosis)
  expectOk(startTask({ root: diagnosis, id: 'B-1', noTracker: true, type: 'bug' }))

  assert.equal(hasDelegation(asAgent(diagnosis, 'claude')), false, 'diagnosis')

  const handoff = bugTask('plan')
  for (const stage of ['implement', 'simplify', 'check', 'local-test', 'review', 'pr'] as const) {
    expectOk(closeStage({ root: handoff, id: 'B-1', stage, evidence: `доказательство ${stage}` }))
  }

  assert.equal(hasDelegation(asAgent(handoff, 'claude')), false, 'handoff')
})

// Ключи пакета документной стадии до появления делегирования.
const LEGACY_KEYS = {
  'test-plan': ['draftPath', 'instructions', 'language', 'rules', 'rulesDir', 'stacks', 'stage', 'targetPath'],
  plan: ['draftPath', 'instructions', 'language', 'rules', 'rulesDir', 'stacks', 'stage', 'targetPath', 'testPlan'],
} as const

test('U14: агент без поддержки: прежний ответ плюс причина; с поддержкой: делегирование', () => {
  for (const agent of ['codex', 'opencode']) {
    if (AGENT_CAPABILITIES[agent].supported) {
      assert.equal(hasDelegation(asAgent(normalTask('spec'), agent)), true, agent)
      continue
    }
    const testPlan = expectPackage(asAgent(normalTask('spec'), agent))
    assert.deepEqual(Object.keys(testPlan.package).sort(), [...LEGACY_KEYS['test-plan'], 'subagentsUnavailable'].sort(), `${agent} test-plan`)
    assert.deepEqual(testPlan.package.instructions, instructionsFor('test-plan', [], { bug: false, jira: false, agent }), `${agent} test-plan`)

    const plan = expectPackage(asAgent(normalTask('test-plan'), agent))
    assert.deepEqual(Object.keys(plan.package).sort(), [...LEGACY_KEYS.plan, 'subagentsUnavailable'].sort(), `${agent} plan`)
    assert.deepEqual(plan.package.instructions, instructionsFor('plan', [], { testPlan: plan.package.testPlan, bug: false, jira: false, agent }), `${agent} plan`)

    const root = normalTask('plan')
    const implement = expectAgentPackage(asAgent(root, agent, 'inline'))
    const planPath = join(root, 'docs', 'plan.md')
    assert.ok(implement.agentPackage.subagentsUnavailable)
    assert.deepEqual(implement.agentPackage, { ...agentPackage('E1', 'implement', { method: 'inline', agent, planPath }), subagentsUnavailable: implement.agentPackage.subagentsUnavailable }, `${agent} implement`)
  }
})

test('U35: flow.subagents: false выключает поле', () => {
  const root = normalTask('spec')
  writeConfig(root, { flow: { subagents: false } })

  assert.equal(hasDelegation(asAgent(root, 'claude')), false)
})

test('U36: отсутствие ключа включает делегирование для claude', () => {
  const root = normalTask('spec')
  writeConfig(root, { documents: {} })

  assert.equal(hasDelegation(asAgent(root, 'claude')), true)
})

test('U37: некорректное значение для claude блокирует', () => {
  const root = normalTask('spec')
  writeConfig(root, { flow: { subagents: 'false' } })

  const response = expectBlocked(asAgent(root, 'claude'))

  assert.match(response.reason, /flow\.subagents/)
})

test('U38: некорректное значение блокирует только агента с поддержкой', () => {
  const root = normalTask('spec')
  writeConfig(root, { flow: { subagents: 'false' } })

  for (const agent of ['codex', 'opencode']) {
    const response = asAgent(root, agent)

    if (AGENT_CAPABILITIES[agent].supported) expectBlocked(response)
    else assert.equal(expectPackage(response).stage, 'test-plan')
    assert.equal(hasDelegation(response), false)
  }
})

test('U39: локальный файл побеждает проектный', () => {
  const root = normalTask('spec')
  writeConfig(root, { flow: { subagents: true } })
  writeConfig(root, { flow: { subagents: false } }, 'dev-conventions.local.json')

  assert.equal(hasDelegation(asAgent(root, 'claude')), false)
})
