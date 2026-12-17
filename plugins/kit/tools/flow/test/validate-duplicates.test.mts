import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { closeStage, skipStage } from '../src/flow.mts'
import { validateDraft } from '../src/validate.mts'
import { begin, expectBlocked, expectOk, seed, tempRoot, writeDoc } from './support.mts'

const block = (tag: string): string[] => Array.from({ length: 8 }, (_, index) => `${tag}${index}`.padEnd(50, 'я'))

const HEADER = ['# План', '', '> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans', '', '## Global Constraints', '', '- Применяется `rules/base/minimal-change.md`.', ''].join('\n')

const TASK = ['### Task 1: Название задачи', '', 'Описание задачи на русском языке.', '', '- [ ] **Step 1: Сделать работу**', ''].join('\n')

const VALID_PLAN = `${HEADER}\n${TASK}`

const duplicate = /Крупное совпадение/

const CARD = ['**U1 · поведение системы**  [unit]', '- Дано: исходное состояние', '- Когда: выполняется действие', '- Тогда: результат корректен', '- Ловит: регрессию поведения', ''].join('\n')

const VALID_TEST_PLAN = ['# Тест-план', '', '## R1 · Требование', '', CARD].join('\n')

const COMBINED_PLAN = [HEADER, '## Тест-кейсы', '', '## R1 · Требование', '', CARD, '', TASK.replace('Описание', '**Test IDs:** U1\n\nОписание')].join('\n')

function writeDraft(root: string, name: string, content: string): void {
  const path = join(root, 'tmp', 'drafts', name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function closeDoc(root: string, stage: 'spec' | 'test-plan', text: string): string {
  const evidence = writeDoc(root, stage, text)
  expectOk(closeStage({ root, id: 'A2', stage, evidence }))
  return evidence
}

const reasonOf = (root: string, draft?: string): string => expectBlocked(validateDraft({ root, draft })).reason

test('U1: спека проверяется без предыдущих документов', () => {
  const root = tempRoot()
  begin(root, 'A2')
  writeDoc(root, 'stray', block('a').join('\n'))
  writeDraft(root, 'a2-design.md', ['# Спека', '', ...block('a')].join('\n'))

  expectOk(validateDraft({ root }))
})

test('U2: тест-план сравнивается с сохранённой спекой и называет оба документа', () => {
  const root = tempRoot()
  begin(root, 'A2')
  const spec = closeDoc(root, 'spec', ['# Спека', '', ...block('a')].join('\n'))
  writeDraft(root, 'a2-test-plan.md', ['# Тест-план', '', ...block('a')].join('\n'))

  const reason = reasonOf(root)

  assert.match(reason, duplicate)
  assert.match(reason, /a2-test-plan\.md/)
  assert.ok(reason.includes(spec))
  assert.match(reason, /строки 3–10 этого документа и строки 3–10 документа spec/)
})

test('U3: план сравнивается с обоими предыдущими документами', () => {
  const root = tempRoot()
  begin(root, 'A2')
  closeDoc(root, 'spec', ['# Спека', ...block('a')].join('\n'))
  closeDoc(root, 'test-plan', ['# Тест-план', ...block('b')].join('\n'))
  writeDraft(root, 'a2-plan.md', [VALID_PLAN, ...block('a'), 'разделитель', ...block('b')].join('\n'))

  const reason = reasonOf(root)

  assert.match(reason, /документа spec/)
  assert.match(reason, /документа test-plan/)
})

test('U4: пропущенная стадия с зарегистрированным документом участвует в сравнении', () => {
  const root = tempRoot()
  begin(root, 'A2')
  const spec = writeDoc(root, 'spec', ['# Спека', ...block('a')].join('\n'))
  expectOk(skipStage({ root, id: 'A2', stage: 'spec', reason: `approved: ${spec}` }))
  expectOk(skipStage({ root, id: 'A2', stage: 'test-plan', reason: 'решение пользователя' }))
  writeDraft(root, 'a2-plan.md', [VALID_PLAN, ...block('a')].join('\n'))

  assert.match(reasonOf(root), /документа spec/)
})

test('U5: объединённый режим не требует отдельного тест-плана', () => {
  const root = tempRoot()
  begin(root, 'A2')
  closeDoc(root, 'spec', '# Спека\n\nОписание поведения на русском языке.')
  expectOk(skipStage({ root, id: 'A2', stage: 'test-plan', reason: 'combined: одна задача' }))
  writeDraft(root, 'a2-plan.md', COMBINED_PLAN)

  expectOk(validateDraft({ root }))
})

test('U6: выбранный через --draft черновик сравнивается с доказательствами', () => {
  const root = tempRoot()
  begin(root, 'A2')
  closeDoc(root, 'spec', ['# Спека', ...block('a')].join('\n'))
  writeDraft(root, 'a2-test-plan.md', VALID_TEST_PLAN)
  writeDoc(root, 'other', ['# Другой', ...block('a')].join('\n'))

  expectOk(validateDraft({ root }))
  assert.match(reasonOf(root, 'docs/other.md'), duplicate)
})

test('U7: посторонние файлы и пропущенная без документа стадия не сравниваются', () => {
  const root = tempRoot()
  begin(root, 'A2')
  expectOk(skipStage({ root, id: 'A2', stage: 'spec', reason: 'нет документа' }))
  const text = [VALID_TEST_PLAN, ...block('a')].join('\n')
  writeDraft(root, 'a2-test-plan.md', text)
  writeDoc(root, 'stray', text)

  expectOk(validateDraft({ root }))
})

test('U18: диагностика идёт по порядку стадий, затем по началу текущего и предыдущего документа', () => {
  const root = tempRoot()
  begin(root, 'A2')
  const x = block('x')
  const y = block('y')
  closeDoc(root, 'spec', x.join('\n'))
  closeDoc(root, 'test-plan', [...y, 'разделитель', ...x].join('\n'))
  writeDraft(root, 'a2-plan.md', [...x, 'с1', ...y, 'с2', ...x].join('\n'))

  const reason = reasonOf(root)
  const expected = [
    'строки 1–8 этого документа и строки 1–8 документа spec',
    'строки 19–26 этого документа и строки 1–8 документа spec',
    'строки 1–8 этого документа и строки 10–17 документа test-plan',
    'строки 10–17 этого документа и строки 1–8 документа test-plan',
    'строки 19–26 этого документа и строки 10–17 документа test-plan',
  ].map(part => reason.indexOf(part))

  assert.ok(expected.every(position => position >= 0))
  assert.deepEqual([...expected].sort((a, b) => a - b), expected)
})

test('U19: ошибки чтения, формата и совпадения накапливаются в одном ответе', () => {
  const root = tempRoot()
  const testPlan = writeDoc(root, 'tests', ['# Тест-план', ...block('b')].join('\n'))
  seed(root, 'A2', [
    { name: 'ticket', status: 'done', evidence: 'т' },
    { name: 'in-progress', status: 'done', evidence: 'т' },
    { name: 'spec', status: 'done', evidence: 'docs/missing-spec.md' },
    { name: 'test-plan', status: 'done', evidence: testPlan },
  ])
  writeDraft(root, 'a2-plan.md', ['# План', ...block('b')].join('\n'))

  const reason = reasonOf(root)

  assert.match(reason, /docs\/missing-spec\.md/)
  assert.match(reason, /Нет задач/)
  assert.match(reason, /документа test-plan/)
})

test('U20: корректные документы без дублей сохраняют успешный ответ', () => {
  const root = tempRoot()
  begin(root, 'A2')
  closeDoc(root, 'spec', ['# Спека', ...block('a')].join('\n'))
  expectOk(skipStage({ root, id: 'A2', stage: 'test-plan', reason: 'решение пользователя' }))
  writeDraft(root, 'a2-plan.md', VALID_PLAN)

  const response = expectOk(validateDraft({ root }))

  assert.deepEqual(Object.keys(response).sort(), ['result', 'stage', 'task', 'taskCount', 'valid'])
})

test('U21: диагностика указывает файлы и диапазоны, но не печатает содержимое', () => {
  const root = tempRoot()
  begin(root, 'A2')
  closeDoc(root, 'spec', ['# Спека', ...block('secret')].join('\n'))
  writeDraft(root, 'a2-test-plan.md', ['# Тест-план', ...block('secret')].join('\n'))

  const reason = reasonOf(root)

  assert.match(reason, /spec\.md/)
  assert.match(reason, /строки 2–9/)
  assert.match(reason, /ссылк/)
  assert.match(reason, /исключени/)
  assert.doesNotMatch(reason, /secret0/)
})

test('U22: каждое недоступное доказательство указывается отдельно', () => {
  const root = tempRoot()
  seed(root, 'A2', [
    { name: 'ticket', status: 'done', evidence: 'т' },
    { name: 'in-progress', status: 'done', evidence: 'т' },
    { name: 'spec', status: 'done', evidence: 'docs/missing-spec.md' },
    { name: 'test-plan', status: 'done', evidence: 'docs/missing-tests.md' },
  ])
  writeDraft(root, 'a2-plan.md', VALID_PLAN)

  const reason = reasonOf(root)

  assert.match(reason, /стадии spec недоступен: docs\/missing-spec\.md/)
  assert.match(reason, /стадии test-plan недоступен: docs\/missing-tests\.md/)
})
