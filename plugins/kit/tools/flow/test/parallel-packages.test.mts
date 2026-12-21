import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentPackage } from '../src/stage-work.mts'

const text = (stage: 'tests' | 'merge'): string => agentPackage('A1', stage).instructions.join('\n')

test('пакеты tests и merge говорят о видах, требуемых тест-планом, без списка из четырёх видов', () => {
  assert.match(text('merge'), /требуем\S* тест-планом/)
  assert.match(text('merge'), /requiredKinds/)
  assert.match(text('tests'), /требуем\S* тест-планом/)
  assert.match(text('tests'), /Скриншотные кейсы пишет ветка implement/)
  assert.match(text('tests'), /flow done tests/)
  for (const stage of ['tests', 'merge'] as const) assert.doesNotMatch(text(stage), /unit\|screenshot\|integration\|e2e/)
})
