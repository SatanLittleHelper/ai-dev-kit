import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RESULT_FORMAT } from '../src/subagent-protocol.mts'
import { expectPackage } from './support.mts'
import { asAgent, mainText, normalTask, taskText } from './subagent-support.mts'

const lineStarting = (text: string, prefix: string): string => text.split('\n').find(line => line.startsWith(prefix)) ?? ''

test('U22: формат одинаков в задании и в инструкции основному агенту', () => {
  const response = asAgent(normalTask('spec'), 'claude')
  const block = RESULT_FORMAT.join('\n')

  assert.ok(taskText(response).includes(block))
  assert.ok(mainText(response).includes(block))
  for (const token of ['RESULT: done', 'путь результата', 'RESULT: needs-input', 'вопрос и варианты дословно', 'RESULT: skip-proposal', 'RESULT: blocked', 'причина', 'Ответ без RESULT считается blocked']) {
    assert.ok(block.includes(token), token)
  }
})

test('U23: реакции на результат субагента', () => {
  const document = mainText(asAgent(normalTask('spec'), 'claude'))
  const implement = mainText(asAgent(normalTask('plan'), 'claude', 'inline'))

  assert.ok(lineStarting(document, 'RESULT: done —').includes('flow submit'))
  assert.ok(lineStarting(implement, 'RESULT: done —').includes('flow done implement --evidence tmp/flow/E1/implement.md'))
  const question = lineStarting(document, 'RESULT: needs-input —')
  assert.ok(question.includes('дословно') && question.includes('SendMessage'))
  const blockedLine = lineStarting(document, 'RESULT: blocked или ответ без RESULT —')
  assert.ok(blockedLine.includes('не обходите'))
  assert.ok(document.includes('Не выполняйте стадию сами'))
})

test('U24: skip-proposal при разрешённом пропуске: flow skip с причиной', () => {
  const line = lineStarting(mainText(asAgent(normalTask('spec'), 'claude')), 'RESULT: skip-proposal —')

  assert.ok(line.includes('допускают пропуск'))
  assert.ok(line.includes('flow skip <стадия> --reason "<причина>"'))
})

test('U25: skip-proposal при запрещённом пропуске: сообщение пользователю, без flow skip', () => {
  const line = lineStarting(mainText(asAgent(normalTask('spec'), 'claude')), 'RESULT: skip-proposal —')

  assert.ok(line.includes('не допускают, не выполняйте flow skip'))
  assert.ok(line.includes('ждите его решения'))
})

test('U26: pending и pending с stall различаются', () => {
  const line = lineStarting(mainText(asAgent(normalTask('spec'), 'claude')), 'pending —')

  assert.ok(line.includes('flow wait'))
  assert.ok(line.includes('stall'))
  assert.ok(line.includes('спросите, ждать или прервать'))
})

test('U27: review-feedback: обычная итерация и исчерпанный лимит', () => {
  const text = mainText(asAgent(normalTask('spec'), 'claude'))
  const normal = lineStarting(text, 'review-feedback в обычной итерации')
  const limit = lineStarting(text, 'review-feedback при исчерпанном лимите')

  assert.ok(normal.includes('record-iteration') && normal.includes('flow submit'))
  assert.ok(limit.includes('instruction') && limit.includes('без record-iteration'))
})

test('U28: после каждого submit и wait ответ разбирается заново', () => {
  const text = mainText(asAgent(normalTask('spec'), 'claude'))

  assert.ok(text.includes('После каждого flow submit и flow wait разбирайте фактический ответ заново'))
  const annotated = lineStarting(text, 'annotated —')
  assert.ok(annotated.includes('flow validate') && annotated.includes('разберите ответ flow submit'))
  assert.ok(text.includes('flow wait выполняйте только после pending'))
})

test('U29: строки review-handoff, approved, dismissed, blocked', () => {
  const text = mainText(asAgent(normalTask('spec'), 'claude'))

  assert.ok(lineStarting(text, 'review-handoff —').includes('основной агент'))
  assert.ok(lineStarting(text, 'approved —').includes('flow wait не выполняйте'))
  assert.ok(lineStarting(text, 'dismissed —').includes('не продолжайте'))
  assert.ok(lineStarting(text, 'blocked —').includes('reason'))
  const implement = mainText(asAgent(normalTask('plan'), 'claude', 'inline'))
  assert.equal(implement.includes('review-handoff'), false)
  assert.equal(expectPackage(asAgent(normalTask('spec'), 'claude')).stage, 'test-plan')
})
