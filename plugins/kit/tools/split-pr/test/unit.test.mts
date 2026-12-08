import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPlan, layout, prRoute } from '../src/blocks.mts'
import { parseNameStatus, splitKinds } from '../src/files.mts'

const block = (files: string[], over: Record<string, unknown> = {}) => ({ commitMessage: 'm', reason: 'r', files, ...over })
const many = (count: number, ext = 'ts') => Array.from({ length: count }, (_, i) => `f${i}.${ext}`)

test('U1 классификация по расширению и пути', () => {
  const assets = ['README.md', 'docs/x.mdx', 'logo.svg', 'ru.po', 'README', 'pkg/CHANGELOG']
  const logic = ['src/a.ts', 'package.json', 'changelog.service.ts', 'src/readme-parser.ts']
  assert.deepEqual(splitKinds([...logic, ...assets]), { logic, assets })
})

test('U2 разбор --name-status -z', () => {
  const raw = ['M', 'a b.ts', 'D', 'gone.ts', 'R087', 'old.ts', 'new.ts', 'A', 'x.ts', ''].join('\0')
  assert.deepEqual(parseNameStatus(raw), [{ path: 'a b.ts' }, { path: 'gone.ts' }, { path: 'new.ts', from: 'old.ts' }, { path: 'x.ts' }])
})

test('U3 пропущенный файл отклоняется', () => {
  assert.match(checkPlan([block(['a', 'b'])], ['a', 'b', 'c']).join(), /c/)
})

test('U4 дубликат и неизвестный файл отклоняются', () => {
  assert.match(checkPlan([block(['a']), block(['a', 'b'])], ['a', 'b']).join(), /a/)
  assert.match(checkPlan([block(['a', 'zzz'])], ['a']).join(), /zzz/)
})

test('U5 лимит 15 logic-файлов', () => {
  const ok = (files: string[], over = {}) => checkPlan([block(files, over)], files).length === 0
  assert.equal(ok(many(15)), true)
  assert.equal(ok(many(16)), false)
  assert.equal(ok(many(16), { capExceededReason: 'связаны' }), true)
  assert.equal(ok([...many(15), ...many(5, 'md')]), true)
})

test('U6 пустое сообщение коммита отклоняется', () => {
  assert.match(checkPlan([block(['a'], { commitMessage: '  ' })], ['a']).join(), /Блок 1/)
})

test('U7 имена веток и base по порядку', () => {
  assert.deepEqual(layout('feat', 'main', 0, 3), [
    { index: 1, branch: 'feat', baseBranch: 'main' },
    { index: 2, branch: 'feat-2', baseBranch: 'feat' },
    { index: 3, branch: 'feat-3', baseBranch: 'feat-2' },
  ])
})

test('U8 маршрут создания PR', () => {
  assert.equal(prRoute('git@github.com:o/r.git', true, true), 'github')
  assert.equal(prRoute('https://forge.example/o/r.git', true, false), 'forgejo')
  assert.equal(prRoute('https://forge.example/o/r.git', false, true), 'manual')
  assert.equal(prRoute('ssh://git@ssh.github.com:443/o/r.git', true, true), 'github')
  assert.equal(prRoute('https://gitlab.com/o/r.git', true, true), 'manual')
  assert.equal(prRoute('', true, true), 'manual')
})
