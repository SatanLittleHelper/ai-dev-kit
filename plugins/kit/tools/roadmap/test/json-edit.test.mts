import assert from 'node:assert/strict'
import { test } from 'node:test'
import { updateStepText } from '../src/json-edit.mts'

test('сохраняет вложенные структуры, экранированные строки и форматирование', () => {
  const text = '{\r\n  "steps": [{"id":"A\\u0031", "ticket":"TBD", "stepFolder":null, "extra":{"ticket":"unchanged", "text":"}\\\"["}, "dependsOn":["X", "Y"]}, {"id":"A2", "stepFolder":null}]\r\n}\r\n'
  const expected = text.replace('"ticket":"TBD"', '"ticket":"ABC-1"').replace('"stepFolder":null', '"stepFolder":"docs/a/"')
  assert.equal(updateStepText(text, 'A1', 'ABC-1', 'docs/a/', true), expected)
})

test('добавляет отсутствующее поле и сохраняет остальной текст', () => {
  const text = '{"steps":[{"id":"A1","ticket":"TBD"}]}'
  const result = updateStepText(text, 'A1', 'TBD', 'docs/a/', false)
  assert.equal(result, '{"steps":[{"id":"A1","ticket":"TBD", "stepFolder": "docs/a/"}]}')
  assert.equal(JSON.parse(result).steps[0].stepFolder, 'docs/a/')
})

test('не меняет текст при совпадающих значениях и отклоняет отсутствующий шаг', () => {
  const text = '{ "steps": [{ "id": "A1", "ticket": "ABC-1", "stepFolder": "a" }] }\n'
  assert.equal(updateStepText(text, 'A1', 'ABC-1', 'a', true), text)
  assert.throws(() => updateStepText(text, 'A2', 'ABC-1', 'a', true), /A2/)
})

test('изменение нескольких вложенных полей сохраняет остальные массивы и отступы', async () => {
  const { updateStepFields } = await import('../src/json-edit.mts')
  const text = '{\n  "steps": [{"id":"A1", "dependsOn": ["X", "Y"], "estimate": {"manual": {"min": 1, "max": 2}, "agent": {"min": 0.5, "max": 1}}}]\n}\n'
  const result = updateStepFields(text, 'A1', { estimate: { manual: { min: 1, max: 2 }, agent: { min: 0.5, max: 1 }, actualDays: 3 }, status: 'closed' })
  assert.equal(result, text.replace('"max": 1}}', '"max": 1}, "actualDays": 3}, "status": "closed"'))
})
