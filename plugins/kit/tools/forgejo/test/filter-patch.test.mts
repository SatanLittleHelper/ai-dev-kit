import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classify } from '../src/review/classify.mts'
import { filterPatch, splitPatch } from '../src/review/filter-patch.mts'
import { A_SPEC, A_TS, GUIDE, PATCH } from './session-harness.mts'

const RULES = { tests: ['**/*.spec.*'], docs: ['docs/**'] }
const BINARY = 'diff --git a/img/logo.png b/img/logo.png\nindex 111..222 100644\nBinary files a/img/logo.png and b/img/logo.png differ\n'
const RENAME = 'diff --git a/old.spec.ts b/new.spec.ts\nsimilarity index 100%\nrename from old.spec.ts\nrename to new.spec.ts\n'

test('U14: переименованный файл классифицируется по новому пути', () => {
  const [block] = splitPatch(RENAME)
  assert.equal(block.path, 'new.spec.ts')
  assert.equal(classify(block.path, RULES), 'tests')
})

test('U15: скрытые файлы вырезаются целыми блоками, остальной патч не меняется', () => {
  const result = filterPatch(A_TS + A_SPEC + GUIDE, { tests: ['**/*.spec.*'] })
  assert.equal(result.patch, A_TS + GUIDE)
  assert.deepEqual(result.kept, ['src/a.ts', 'docs/guide.md'])
})

test('U16: результат содержит счётчик и манифест скрытого', () => {
  const result = filterPatch(PATCH, RULES)
  assert.equal(result.hidden.length, 2)
  assert.deepEqual(result.hidden, [{ path: 'src/a.spec.ts', category: 'tests' }, { path: 'docs/guide.md', category: 'docs' }])
  assert.equal(result.hiddenAll, false)
})

test('U17: скрыты все файлы — патч пуст, это сообщается', () => {
  const result = filterPatch(A_SPEC + GUIDE, RULES)
  assert.equal(result.patch, '')
  assert.equal(result.hiddenAll, true)
})

test('U18: блоки без хунков (бинарные файлы, чистое переименование) вырезаются корректно', () => {
  const result = filterPatch(A_TS + BINARY + RENAME, { tests: ['**/*.spec.*'], generated: ['img/**'] })
  assert.equal(result.patch, A_TS)
  assert.deepEqual(result.hidden.map(file => file.path), ['img/logo.png', 'new.spec.ts'])
})

test("отбор сохраняет переименование по старому или новому пути", async () => {
  const { selectReviewFiles } = await import("../src/review/filter-patch.mts")
  assert.equal(selectReviewFiles(RENAME, new Set(["old.spec.ts"])).patch, RENAME)
  assert.equal(selectReviewFiles(RENAME, new Set(["new.spec.ts"])).patch, RENAME)
  assert.deepEqual(selectReviewFiles(RENAME, new Set()).hidden, ["new.spec.ts"])
})

test("отбор скрывает целые блоки и сохраняет порядок остальных", async () => {
  const { selectReviewFiles } = await import("../src/review/filter-patch.mts")
  const result = selectReviewFiles(PATCH, new Set(["src/a.ts", "docs/guide.md"]))
  assert.equal(result.patch, A_TS + GUIDE)
  assert.deepEqual(result.hidden, ["src/a.spec.ts"])
})
