import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expectPackage, readStateFile } from './support.mts'
import { asAgent, hasDelegation, mainText, normalTask, taskText } from './subagent-support.mts'

test('U30: запасной путь для документной стадии', () => {
  const root = normalTask('spec')
  const response = asAgent(root, 'claude')
  const draft = expectPackage(response).package.draftPath

  const text = mainText(response)

  assert.ok(text.includes('Если идентификатора субагента нет'))
  assert.ok(text.includes(`путь текущего черновика ${draft}`))
  assert.ok(text.includes('текст ответа пользователя или замечаний'))
})

test('U31: запасной путь для implement', () => {
  const text = mainText(asAgent(normalTask('plan'), 'claude', 'inline'))

  assert.ok(text.includes('git status') && text.includes('git diff'))
  assert.ok(text.includes('tmp/flow/E1/implement.md'))
  assert.ok(text.includes('сделанное лежит в рабочем дереве'))
  assert.equal(text.includes('sidecar implement status'), false)
})

test('U32: запасной путь для sidecar-implement начинается с status сайдкара', () => {
  const text = mainText(asAgent(normalTask('plan'), 'claude', 'sidecar-implement'))

  assert.ok(text.includes('sidecar implement status'))
  assert.ok(text.includes('handoff=true') && text.includes('--result-file'))
  assert.ok(text.includes('файл запрещён'))
  assert.ok(text.includes('повторно не выполнять'))
})

test('U33: смена метода идёт через flow next --method', () => {
  const root = normalTask('plan')
  assert.equal(taskText(asAgent(root, 'claude', 'inline')).includes('внешний процесс'), false)

  assert.ok(taskText(asAgent(root, 'claude', 'sidecar-implement')).includes('внешний процесс'))
  assert.equal(readStateFile(root, 'E1').method, 'sidecar-implement')

  const sdd = asAgent(root, 'claude', 'subagent-driven-development')
  assert.equal(readStateFile(root, 'E1').method, 'subagent-driven-development')
  assert.equal(hasDelegation(sdd), false)
  assert.ok(mainText(asAgent(root, 'claude', 'inline')).includes('flow next --method <метод>'))
})
