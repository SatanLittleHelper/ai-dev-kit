import assert from 'node:assert/strict'
import { test } from 'node:test'
import { skipStage } from '../src/flow.mts'
import { instructionsFor } from '../src/instructions.mts'
import { nextPackage } from '../src/next.mts'
import { reviewFocus } from '../src/review.mts'
import { seedRules } from './rules-support.mts'
import { begin, closeThrough, expectAgentPackage, expectOk, expectPackage, getState, reach, tempRoot } from './support.mts'
import { closeDoc, startParallel } from './parallel-support.mts'

const NOW = new Date(2026, 10, 23)

type Options = Parameters<typeof nextPackage>[0]

const documentText = (options: Options): string => expectPackage(nextPackage(options)).package.instructions.join('\n')
const agentText = (options: Options): string => expectAgentPackage(nextPackage(options)).agentPackage.instructions.join('\n')

// Условия, которые обязана содержать любая инструкция о совместимости.
const CONDITIONS = [
  /без решения пользователя/,
  /неконтролируемые потребители/,
  /не удаляйте и не сохраняйте молча/,
  /rules\/base\/no-legacy\.md/,
]

function assertDocument(text: string): void {
  for (const condition of CONDITIONS) assert.match(text, condition)
  assert.match(text, /tmp\/flow\/<id>\/compat\.md/)
  assert.match(text, /скопируйте его в раздел «Совместимость»/)
}

function assertImplement(text: string, id: string): void {
  for (const condition of CONDITIONS) assert.match(text, condition)
  assert.match(text, new RegExp(`tmp/flow/${id}/compat\\.md`))
  assert.match(text, /номер записи/)
}

test('spec на прежнем маршруте: правило о совместимости и запись сразу в файл', () => {
  const root = tempRoot()
  seedRules(root)
  begin(root)

  assertDocument(documentText({ root, now: NOW }))
})

test('plan на прежнем маршруте: правило о совместимости и запись сразу в файл', () => {
  const root = tempRoot()
  seedRules(root)
  begin(root)
  closeThrough(root, 'A1', 'test-plan')

  assertDocument(documentText({ root, now: NOW }))
})

test('implement на прежнем маршруте: правило и файл записи', () => {
  const root = tempRoot()
  begin(root)
  reach(root, 'A1', 'implement')

  assertImplement(agentText({ root, now: NOW, method: 'inline' }), 'A1')
})

test('test-plan и diagnosis не получают строку о совместимости', () => {
  for (const stage of ['test-plan', 'diagnosis'] as const) {
    assert.doesNotMatch(instructionsFor(stage, []).join('\n'), /no-legacy\.md/, stage)
  }
})

test('маршрут parallel: пакеты spec, plan и implement содержат правило', () => {
  const { root, id } = startParallel()
  seedRules(root)

  assertDocument(documentText({ root, id, now: NOW, agent: 'claude' }))
  closeDoc(root, id, 'spec')
  assertDocument(documentText({ root, id, now: NOW, agent: 'claude' }))
  closeDoc(root, id, 'plan')
  closeDoc(root, id, 'test-plan')

  assertImplement(agentText({ root, id, now: NOW, stage: 'implement', agent: 'claude', method: 'inline' }), id)
})

test('simplify: пакет велит заносить легаси в «Замечено» и не удалять', () => {
  const root = tempRoot()
  begin(root)
  reach(root, 'A1', 'simplify')

  const text = agentText({ root, now: NOW })

  assert.match(text, /Совместимость не удаляйте/)
  assert.match(text, /«Замечено»/)
  assert.match(text, /tmp\/flow\/A1\/compat\.md/)
  assert.match(text, /Если файла нет, записей нет/)
})

test('check: пакет передаёт критерий ревьюеру и задаёт порядок по спорному пути', () => {
  const root = tempRoot()
  begin(root)
  reach(root, 'A1', 'check')

  const text = agentText({ root, now: NOW })

  assert.match(text, /Существенное замечание: совместимость/)
  assert.match(text, /наибольшим номером/)
  assert.match(text, /Включите этот критерий и путь tmp\/flow\/A1\/compat\.md в задание ревьюеру кода/)
  assert.match(text, /Обычные замечания исправляйте молча, но .* сначала спросите/)
  assert.match(text, /superpowers:requesting-code-review/)
})

test('фокус ревью спеки и плана содержит критерий по файлу записи', () => {
  const root = tempRoot()
  seedRules(root)
  begin(root)
  const spec = reviewFocus(root, getState(root, 'A1'), 'spec')
  expectOk(skipStage({ root, id: 'A1', stage: 'spec', reason: 'не нужна' }))
  const plan = reviewFocus(root, getState(root, 'A1'), 'plan')

  for (const focus of [spec, plan]) {
    assert.match(focus, /Существенное замечание: совместимость/)
    assert.match(focus, /наибольшим номером в tmp\/flow\/A1\/compat\.md/)
    assert.match(focus, /лишь копия/)
    assert.match(focus, /пределах записи замечанием не является/)
  }
})
