import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { classify, settingsFrom } from '../src/review/classify.mts'
import { readDevConventions } from '../src/devconv.mts'

const DEFAULTS = settingsFrom(JSON.parse(readFileSync(new URL('../../../../../defaults/dev-conventions.defaults.json', import.meta.url), 'utf8')) as Record<string, unknown>).rules
const BASE = '.claude/dev-conventions.json'
const LOCAL = '.claude/dev-conventions.local.json'
const reader = (files: Record<string, string>) => (path: string): string => {
  if (!(path in files)) throw new Error(`ENOENT ${path}`)
  return files[path]
}

test('U9: файлы относятся к категориям по дефолтным глобам', () => {
  const cases: Array<[string, string | null]> = [
    ['src/a.spec.ts', 'tests'], ['docs/guide.md', 'docs'], ['docs/feat/roadmap.md', 'roadmap'],
    ['package-lock.json', 'lockfiles'], ['dist/app.js', 'generated'], ['src/a.ts', null],
  ]
  for (const [path, category] of cases) assert.equal(classify(path, DEFAULTS), category, path)
})

test('U10: файл с несколькими категориями получает наиболее конкретную', () => {
  assert.equal(classify('docs/feat/roadmap.md', DEFAULTS), 'roadmap')
  assert.equal(classify('docs/feat/roadmap.md', { docs: ['docs/**'] }), 'docs')
})

test('штатные глобы скрывают интеграционные и e2e-тесты с суффиксом -spec', () => {
  for (const path of ['src/report.integration-spec.ts', 'test-e2e/report.e2e-spec.ts']) {
    assert.equal(classify(path, DEFAULTS), 'tests', path)
  }
})

test('U11: пользовательские глобы заменяют дефолтные для своей категории', () => {
  const rules = settingsFrom({ review: { hide: { tests: ['e2e/**'] } } }).rules
  assert.equal(classify('e2e/a.ts', rules), 'tests')
  assert.equal(classify('src/a.spec.ts', rules), null)
})

test('U12: личный набор глобов побеждает общий', () => {
  const rules = settingsFrom(readDevConventions(reader({
    [BASE]: JSON.stringify({ review: { hide: { docs: ['docs/**'] } } }),
    [LOCAL]: JSON.stringify({ review: { hide: { docs: ['notes/**'] } } }),
  }))).rules
  assert.equal(classify('docs/guide.md', rules), null)
  assert.equal(classify('notes/a.md', rules), 'docs')
})

test('U13: скрываются только категории, перечисленные как скрытые', () => {
  const rules = settingsFrom({ review: { hide: { tests: ['**/*.spec.*'], docs: ['docs/**'], lockfiles: false } } }).rules
  assert.equal(classify('package-lock.json', rules), null)
  assert.equal(classify('src/a.spec.ts', rules), 'tests')
  assert.deepEqual(Object.keys(rules).sort(), ['docs', 'tests'])
})
