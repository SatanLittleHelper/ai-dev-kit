import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { closeStage } from '../src/flow.mts'
import { expectOk, expectPackage, writeDoc } from './support.mts'
import { ruleText } from './rules-support.mts'
import { asAgent, freshTask, normalTask, taskText } from './subagent-support.mts'

test('U15: задание называет задачу, стадию и пути результата', () => {
  const root = normalTask('test-plan')

  const response = expectPackage(asAgent(root, 'claude'))
  const task = response.package.subagentTask ?? ''

  assert.equal(response.stage, 'plan')
  assert.ok(task.includes('E1'))
  assert.ok(task.includes('стадию plan'))
  assert.ok(task.includes(response.package.draftPath))
  assert.ok(task.includes('русский'))
})

test('U16: правила кита идут текстом из пакета', () => {
  const root = normalTask('spec')

  const task = taskText(asAgent(root, 'claude'))

  for (const file of ['skills/writing-test-plans.md', 'base/testing.md', 'base/test-execution-policy.md']) {
    assert.ok(task.includes(ruleText(file)), file)
  }
})

test('U17: пути документов даны ссылками, содержимое не вставлено', () => {
  const root = freshTask()
  expectOk(closeStage({ root, id: 'E1', stage: 'spec', evidence: writeDoc(root, 'spec', 'СОДЕРЖИМОЕ-СПЕКИ-17') }))
  expectOk(closeStage({ root, id: 'E1', stage: 'test-plan', evidence: writeDoc(root, 'test-plan', 'СОДЕРЖИМОЕ-ТЕСТ-ПЛАНА-17') }))
  expectOk(closeStage({ root, id: 'E1', stage: 'plan', evidence: writeDoc(root, 'plan', 'СОДЕРЖИМОЕ-ПЛАНА-17') }))

  const task = taskText(asAgent(root, 'claude', 'inline'))

  for (const name of ['plan', 'test-plan']) assert.ok(task.includes(join(root, 'docs', `${name}.md`)), name)
  assert.equal(/СОДЕРЖИМОЕ-/.test(task), false)
})

test('U18: правила проекта: читать самому, текст не вставлен', () => {
  const root = normalTask('spec')
  writeFileSync(join(root, 'CLAUDE.md'), 'МАРКЕР-ПРАВИЛА-ПРОЕКТА')
  writeFileSync(join(root, 'AGENTS.md'), 'МАРКЕР-ПРАВИЛА-ПРОЕКТА')

  const task = taskText(asAgent(root, 'claude'))

  assert.ok(task.includes('CLAUDE.md') && task.includes('AGENTS.md'))
  assert.ok(task.includes('вложенные'))
  assert.ok(task.includes('отсутствующий файл пропустите'))
  assert.equal(task.includes('МАРКЕР-ПРАВИЛА-ПРОЕКТА'), false)
})

test('U19: запреты и их приоритет над инструкциями пакета', () => {
  const root = normalTask('test-plan')

  const task = taskText(asAgent(root, 'claude'))

  for (const word of ['git commit', 'push', 'reset', 'rebase', 'checkout', 'вложенных субагентов', 'flow submit', 'flow wait', 'flow done', 'flow skip', 'сильнее']) {
    assert.ok(task.includes(word), word)
  }
})

test('U20: итог документной стадии — flow validate, итог implement — файл-доказательство', () => {
  const plan = normalTask('test-plan')
  assert.ok(taskText(asAgent(plan, 'claude')).includes('flow validate'))

  const implement = normalTask('plan')
  assert.ok(taskText(asAgent(implement, 'claude', 'inline')).includes('tmp/flow/E1/implement.md'))
})

test('U21: модель субагента не задаётся', () => {
  const root = normalTask('spec')

  const response = expectPackage(asAgent(root, 'claude'))

  assert.equal('model' in response.package, false)
  assert.equal(/\bmodel\b/i.test(response.package.subagentTask ?? ''), false)
})

test('U34: задание с сайдкаром содержит правила вопросов и сбоев', () => {
  const root = normalTask('plan')

  const sidecar = taskText(asAgent(root, 'claude', 'sidecar-implement'))
  const inline = taskText(asAgent(root, 'claude', 'inline'))

  assert.ok(sidecar.includes('kit:sidecar-implement'))
  assert.ok(sidecar.includes('RESULT: needs-input') && sidecar.includes('RESULT: blocked') && sidecar.includes('hint'))
  assert.equal(inline.includes('внешний процесс'), false)
})
