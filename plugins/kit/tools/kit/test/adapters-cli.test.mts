import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeRepo, write } from './fixtures.mts'
import { dispatch } from '../cli/run.mts'

const CWD = process.cwd()

const validCatalog = [
  { id: 'opencode', name: 'OpenCode', status: 'planned' },
  { id: 'codex', name: 'Codex', status: 'ready' },
]
const repoWith = (json: string) => makeRepo(root => write(root, 'registry/adapters.json', json))

test('I1 kit adapters читает каталог из выбранного корня и выдаёт JSON в его порядке', () => {
  const root = repoWith(JSON.stringify(validCatalog))
  const json = dispatch(['adapters', '--repo-root', root], CWD)
  assert.equal(json.code, 0, `stderr: ${json.stderr}`)
  assert.equal(json.stderr, '')
  assert.deepEqual(JSON.parse(json.stdout), validCatalog)
})

test('I2 --text выводит идентификатор, имя и статус', () => {
  const root = repoWith(JSON.stringify(validCatalog))
  const readable = dispatch(['adapters', '--text'], root)
  assert.equal(readable.code, 0, `stderr: ${readable.stderr}`)
  assert.match(readable.stdout, /opencode\s+OpenCode\s+planned/)
  assert.match(readable.stdout, /codex\s+Codex\s+ready/)
})

test('I3 ошибки каталога дают ненулевой код, причину в stderr и пустой stdout', () => {
  const cases: Array<[string, (() => string) | undefined, RegExp]> = [
    ['отсутствующий файл', undefined, /adapters\.json.*(не найден|нет)/],
    ['битый JSON', () => '{ это не json', /не разбирается/],
    ['дубликат идентификатора', () => JSON.stringify([
      { id: 'codex', name: 'Codex', status: 'planned' },
      { id: 'codex', name: 'Codex Second', status: 'ready' },
    ]), /дубликат.*codex/i],
    ['неизвестный статус', () => JSON.stringify([
      { id: 'claude', name: 'Claude', status: 'beta' },
    ]), /статус.*beta|beta.*статус/i],
  ]
  for (const [title, body, reason] of cases) {
    const root = body ? repoWith(body()) : makeRepo()
    const r = dispatch(['adapters', '--repo-root', root], CWD)
    assert.equal(r.code, 2, `${title}: ожидался код 2, stderr: ${r.stderr}`)
    assert.match(r.stderr, reason, `${title}:stderr не несёт причину: ${r.stderr}`)
    assert.match(r.stderr, /registry\/adapters\.json/, `${title}:stderr обязан указывать путь: ${r.stderr}`)
    assert.equal(r.stdout, '', `${title}: ошибочный каталог не должен печатать список`)
  }
})

test('I4 маршрут adapters не ломает kit registry validate в обоих форматах', () => {
  const root = makeRepo()
  const json = dispatch(['registry', 'validate', '--repo-root', root], CWD)
  assert.equal(json.code, 0, `stderr: ${json.stderr}`)
  assert.deepEqual(JSON.parse(json.stdout), { ok: true, code: 0, findings: [] })
  const text = dispatch(['registry', 'validate', '--repo-root', root, '--text'], CWD)
  assert.equal(text.code, 0, `stderr: ${text.stderr}`)
  assert.match(text.stdout, /паритет/)
})
