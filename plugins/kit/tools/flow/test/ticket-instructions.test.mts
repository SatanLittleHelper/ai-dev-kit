import assert from 'node:assert/strict'
import { test } from 'node:test'
import { instructionsFor } from '../src/instructions.mts'

const readsAttachments = (lines: string[]): boolean => lines.some(line => line.includes('--with-description --with-attachments'))

test('тикет Jira: спека и диагноз требуют прочитать описание и вложения', () => {
  assert.ok(readsAttachments(instructionsFor('spec', [], { jira: true })))
  assert.ok(readsAttachments(instructionsFor('diagnosis', [], { bug: true, jira: true })))
})

test('задача без Jira: читать тикет не требуется', () => {
  assert.ok(!readsAttachments(instructionsFor('spec', [])))
})

const delegatesSearch = (lines: string[]): boolean => lines.some(line => line.includes('поиск по коду'))

test('диагноз и план: широкий поиск по коду просят вынести в субагента', () => {
  assert.ok(delegatesSearch(instructionsFor('diagnosis', [], { bug: true })))
  assert.ok(delegatesSearch(instructionsFor('plan', [])))
})

test('спека и тест-план: подсказки про делегирование поиска нет', () => {
  assert.ok(!delegatesSearch(instructionsFor('spec', [])))
  assert.ok(!delegatesSearch(instructionsFor('test-plan', [])))
})
