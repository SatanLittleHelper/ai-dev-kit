import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { lock } from '../src/cache.mts'
import { TOKEN, KEY, link, temp, git, repo, frame, page, world } from './support.mts'

const dump = (dir: string): string => existsSync(dir)
  ? readdirSync(dir, { recursive: true }).map(name => join(dir, String(name))).filter(path => statSync(path).isFile()).map(path => readFileSync(path, 'utf8')).join('\n')
  : ''

const withPage = () => world({ server: { nodes: { '0:1': page('0:1', 'Макеты', [frame()]), '1:2': frame() } } })
const cached = (cwd: string, key = 'KEY') => existsSync(join(cwd, 'tmp/figma', key, 'entries'))

test('U1: без токена просит его задать', async () => {
  const w = world({ env: {} })
  const { answer, exit } = await w.run('pull', link())
  assert.deepEqual([answer.result, exit, w.calls.length], ['needs-input', 2, 0])
  assert.match(answer.question, /FIGMA_TOKEN/)
})

test('U2: различает отклонённый токен, отказ в доступе и пустой узел', async () => {
  const cases = [
    [{ fail: () => ({ status: 403, err: 'Invalid token' }) }, 'needs-input', undefined],
    [{ fail: () => ({ status: 403, err: 'Forbidden' }) }, 'error', 'access'],
    [{ nodes: {} }, 'error', 'not-found'],
  ] as const
  for (const [server, result, kind] of cases) {
    const w = world({ server })
    const { answer } = await w.run('pull', link())
    assert.deepEqual([answer.result, answer.kind], [result, kind])
    assert.equal(existsSync(join(w.cwd, 'tmp/figma/KEY/entries')), false)
  }
})

test('U3: не выдаёт токен в ответах и файлах', async () => {
  const ok = world()
  const good = await ok.run('pull', link())
  const broken = world({ server: { fail: () => new Error(`socket ${TOKEN} closed`) } })
  const bad = await broken.run('pull', link())
  assert.equal(bad.answer.kind, 'network')
  const all = JSON.stringify([good, bad]) + dump(join(ok.cwd, 'tmp')) + dump(join(broken.cwd, 'tmp'))
  assert.equal(all.includes(TOKEN), false)
})

test('U5: на лимит отвечает rate-limit и не повторяет', async () => {
  const w = world({ server: { fail: () => ({ status: 429, headers: { 'retry-after': '120' } }) } })
  const { answer } = await w.run('pull', link())
  assert.deepEqual([answer.kind, answer.retryAfter, w.calls.length], ['rate-limit', 120, 1])
})

test('U6: повторный pull не тратит запрос', async () => {
  const w = withPage()
  await w.run('pull', link('0-1'))
  const before = w.calls.length
  assert.equal((await w.run('pull', link('0-1'))).answer.fromCache, true)
  assert.equal((await w.run('pull', link('1-2'))).answer.fromCache, true)
  assert.equal(w.calls.length, before)
})

test('U7: pull --page скачивает страницу по имени', async () => {
  const w = world({ server: { nodes: { '0:1': page('0:1', 'Макеты', []), '0:2': page('0:2', 'Иконки', []) } } })
  await w.run('pull', link(), '--page', 'Макеты')
  assert.equal(w.tier1().length, 2)
  const { answer } = await w.run('pull', link(), '--page', 'Иконки')
  assert.deepEqual([w.tier1().length, answer.type], [3, 'CANVAS'])
})

test('U8: без node-id и --page отдаёт список страниц', async () => {
  const w = world()
  const { answer } = await w.run('pull', 'https://www.figma.com/design/KEY/name')
  assert.equal(answer.result, 'needs-input')
  assert.match(answer.question, /Макеты, Иконки/)
  assert.equal(w.tier1().length, 1)
  assert.equal(cached(w.cwd), false)
})

test('U9: отклоняет ссылку не на макет Figma', async () => {
  const w = world()
  const { answer, exit } = await w.run('pull', 'https://example.com/design/KEY/n?node-id=1-2')
  assert.deepEqual([answer.kind, exit, w.calls.length], ['usage', 2, 0])
})

test('U12: worktree пользуется кэшем основного чекаута', async () => {
  const w = world()
  git(w.cwd, 'add', '.gitignore')
  git(w.cwd, 'commit', '-qm', 'init')
  await w.run('pull', link())
  const tree = join(temp(), 'wt')
  git(w.cwd, 'worktree', 'add', '-q', tree)
  const other = world({ cwd: tree })
  assert.equal((await other.run('pull', link())).answer.fromCache, true)
  assert.equal(other.calls.length, 0)
})

test('U13: отказывает, если кэш может попасть в коммит', async () => {
  const w = world({ cwd: repo('!/tmp/\n!/tmp/**\n') })
  const { answer, exit } = await w.run('pull', link())
  assert.deepEqual([answer.kind, exit, w.calls.length], ['unprotected', 2, 0])
  assert.equal(existsSync(join(w.cwd, 'tmp/figma')), false)
})

test('U14: второй запуск получает «кэш занят»', async () => {
  const w = world()
  const release = lock(join(w.cwd, 'tmp/figma'))
  const { answer } = await w.run('pull', link())
  assert.deepEqual([answer.kind, w.calls.length], ['busy', 0])
  release()
})

test('U17: вне git пишет в текущий каталог, внутри добавляет исключение', async () => {
  const plain = world({ cwd: temp() })
  await plain.run('pull', link())
  assert.equal(cached(plain.cwd), true)
  const open = world({ cwd: repo('') })
  await open.run('pull', link())
  assert.equal(cached(open.cwd), true)
  assert.doesNotMatch(git(open.cwd, 'status', '--porcelain', '--untracked-files=all').stdout, /tmp\/figma/)
})

test('U18: при недоступном кэше основного чекаута не заводит второй', async () => {
  const w = world()
  git(w.cwd, 'add', '.gitignore')
  git(w.cwd, 'commit', '-qm', 'init')
  const tree = join(temp(), 'wt')
  git(w.cwd, 'worktree', 'add', '-q', tree)
  mkdirSync(join(w.cwd, 'tmp/figma'), { recursive: true })
  chmodSync(join(w.cwd, 'tmp/figma'), 0o500)
  const other = world({ cwd: tree })
  const { answer } = await other.run('pull', link())
  chmodSync(join(w.cwd, 'tmp/figma'), 0o700)
  assert.equal(answer.kind, 'cache')
  assert.equal(existsSync(join(tree, 'tmp/figma')), false)
})
