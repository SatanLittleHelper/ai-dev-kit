import { test } from 'node:test'
import assert from 'node:assert/strict'
import { comment, review, thread } from './helpers.mts'
import { A_TS, PATCH, config, gitOk, harness, hunk } from './session-harness.mts'
import type { GitFn } from './session-harness.mts'

interface Prepared {
  mode: string
  baseSha: string | null
  title: string
  warnings: string[]
  threads: Array<{ id: string; state: string; authorReply: string | null }>
  seeds: Array<{ filePath: string; lineStart: number; side: string; source: string; text: string }>
}

const BRANCH = ['src/a.ts', 'src/a.spec.ts', 'docs/guide.md']
const INTERDIFF = ['diff', '-U15', 'h1', 'h2', '--', ...BRANCH]
const diffs = (h: ReturnType<typeof harness>) => h.calls.git.filter(args => args[0] === 'diff')
// `git diff -U0 h1 h2 -- путь` нужен только переносу строк прошлых замечаний.
const shifted = (header: string): GitFn => args => (args[1] === '-U0' ? { code: 0, stdout: `diff --git a/src/a.ts b/src/a.ts\n${header}\n` } : gitOk(args))
const withThreads = (git: GitFn, ...threads: ReturnType<typeof thread>[]) => harness({ files: config(), git, data: { reviews: { 42: [mine()] }, threads: { 42: { threads, general: [] } } } })
const ownThread = (line: number, commitSha: string, body = 'Тут null') => thread({ id: `11:src/a.ts:${line}`, path: 'src/a.ts', line, commitSha, comments: [comment({ author: 'me', body })] })
const mine = (over: Parameters<typeof review>[0] = {}) => review({ author: 'me', state: 'changes', commitSha: 'h1', submittedAt: '2026-10-01T10:00:00Z', ...over })
const prepared = async (h: ReturnType<typeof harness>, ...extra: string[]): Promise<Prepared> => {
  assert.equal(await h.exec('pr', 'session', 'prepare', '42', ...extra), 0)
  return h.json() as Prepared
}

test('повторное ревью показывает только изменения файлов ветки после прошлого ревью', async () => {
  const git: GitFn = args => (args[0] === 'log' ? { code: 0, stdout: 'src/a.ts\0' } : gitOk(args))
  const h = harness({ files: config(), git, data: { reviews: { 42: [mine()] } } })
  const result = await prepared(h) as Prepared & { hiddenByReview: string[] }
  assert.equal(h.calls.written['tmp/drafts/pr-42.patch'], A_TS)
  assert.equal(h.calls.written['tmp/drafts/pr-42-full.patch'], PATCH)
  assert.deepEqual(diffs(h).at(-1), ['diff', '-U15', 'h1', 'h2', '--', 'src/a.ts'])
  assert.deepEqual(result.hiddenByReview, ['src/a.spec.ts', 'docs/guide.md'])
})

test('U25: при прошлом ревью на другом коммите диф строится от него', async () => {
  const h = harness({ files: config(), git: gitOk, data: { reviews: { 42: [mine()] } } })
  const result = await prepared(h)
  assert.equal(result.mode, 'incremental')
  assert.equal(result.baseSha, 'h1')
  assert.match(result.title, /изменения после прошлого ревью/)
  assert.deepEqual(diffs(h).at(-1), INTERDIFF)
})

test('U26: без прошлого ревью или при совпадении коммитов открывается полный диф', async () => {
  const none = await prepared(harness({ files: config(), git: gitOk }))
  assert.equal(none.mode, 'full')
  const same = await prepared(harness({ files: config(), git: gitOk, data: { reviews: { 42: [mine({ commitSha: 'h2' })] } } }))
  assert.equal(same.mode, 'incremental')
})

test('U27: --full принудительно открывает полный диф', async () => {
  const result = await prepared(harness({ files: config(), git: gitOk, data: { reviews: { 42: [mine()] } } }), '--full')
  assert.equal(result.mode, 'full')
  assert.equal(result.baseSha, null)
})

test('U28: недоступный commitSha прошлого ревью вызывает возврат к полному дифу с предупреждением', async () => {
  const git: GitFn = args => (args[0] === 'cat-file' ? { code: 1, stdout: '' } : gitOk(args))
  const result = await prepared(harness({ files: config(), git, data: { reviews: { 42: [mine()] } } }))
  assert.equal(result.mode, 'full')
  assert.match(result.warnings.join('\n'), /база/)
})

test('U29: в качестве прошлого ревью берётся моё последнее отправленное и не отозванное', async () => {
  const reviews = [
    mine({ id: 'old', commitSha: 'h1', submittedAt: '2026-10-01T10:00:00Z' }),
    mine({ id: 'dismissed', commitSha: 'h0', dismissed: true, submittedAt: '2026-10-03T10:00:00Z' }),
    mine({ id: 'pending', commitSha: 'h9', state: 'pending', submittedAt: '2026-10-04T10:00:00Z' }),
    review({ id: 'other', author: 'dave', commitSha: 'h3', submittedAt: '2026-10-05T10:00:00Z' }),
  ]
  const result = await prepared(harness({ files: config(), git: gitOk, data: { reviews: { 42: reviews } } }))
  assert.equal(result.baseSha, 'h1')
})

test('U30: сводка по прошлым тредам различает «закрыт», «автор ответил», «без ответа»', async () => {
  const threads = [
    thread({ id: '11:src/a.ts:1', resolved: true, comments: [comment({ id: 'a', author: 'me' })] }),
    thread({ id: '11:src/a.ts:2', comments: [comment({ id: 'b', author: 'me' }), comment({ id: 'c', author: 'bob', body: 'Исправил' })] }),
    thread({ id: '11:src/a.ts:3', comments: [comment({ id: 'd', author: 'me' })] }),
    thread({ id: '11:src/a.ts:4', comments: [comment({ id: 'e', author: 'alice' })] }),
  ]
  const result = await prepared(harness({ files: config(), git: gitOk, data: { reviews: { 42: [mine()] }, threads: { 42: { threads, general: [] } } } }))
  assert.deepEqual(result.threads.map(item => [item.id, item.state, item.authorReply]), [
    ['11:src/a.ts:1', 'closed', null], ['11:src/a.ts:2', 'author-replied', 'Исправил'], ['11:src/a.ts:3', 'no-reply', null],
  ])
})

test('U31: подкладываются только треды, чьи строки попали в показанный диф, об остальных есть предупреждение', async () => {
  const h = withThreads(gitOk, ownThread(2, 'h2'), ownThread(50, 'h2', 'Далеко'))
  const result = await prepared(h)
  assert.equal(result.seeds.length, 1)
  assert.deepEqual([result.seeds[0].filePath, result.seeds[0].lineStart, result.seeds[0].side, result.seeds[0].source], ['src/a.ts', 2, 'new', 'claude-context'])
  assert.match(result.seeds[0].text, /Тут null/)
  assert.ok(h.calls.written['tmp/drafts/pr-42-seeds.json'])
  assert.match(result.warnings.join('\n'), /вне показанного диффа: src\/a\.ts:50/)
})

test('заметка со старого коммита переезжает на строку head', async () => {
  const result = await prepared(withThreads(shifted('@@ -0,0 +1,2 @@'), ownThread(1, 'h1')))
  assert.deepEqual(result.seeds.map(seed => seed.lineStart), [3])
  assert.doesNotMatch(result.seeds[0].text, /строка изменилась/)
})

test('удалённые выше строки сдвигают заметку вверх', async () => {
  const result = await prepared(withThreads(shifted('@@ -1,2 +0,0 @@'), ownThread(4, 'h1')))
  assert.deepEqual(result.seeds.map(seed => seed.lineStart), [2])
})

test('заметка на изменённой строке ставится на заменивший фрагмент с пометкой', async () => {
  const result = await prepared(withThreads(shifted('@@ -7 +2,2 @@'), ownThread(7, 'h1')))
  assert.deepEqual(result.seeds.map(seed => seed.lineStart), [2])
  assert.match(result.seeds[0].text, /^Ваш прошлый комментарий:[\s\S]*строка изменилась/)
})

test('без коммита замечания заметка не создаётся и есть предупреждение', async () => {
  const git: GitFn = args => (args[1] === '-U0' ? { code: 128, stdout: '' } : gitOk(args))
  const result = await prepared(withThreads(git, ownThread(2, 'gone')))
  assert.deepEqual(result.seeds, [])
  assert.match(result.warnings.join('\n'), /вне показанного диффа: src\/a\.ts:2/)
})

test('U32: файлы берутся из коммитов ветки без мержей, переименования — обоими путями', async () => {
  const git: GitFn = args => (args[0] === 'log' ? { code: 0, stdout: 'src/a.ts\0' } : gitOk(args))
  const h = harness({ files: config(), git, data: { reviews: { 42: [mine()] } } })
  assert.equal((await prepared(h)).mode, 'incremental')
  assert.deepEqual(h.calls.git.find(args => args[0] === 'log'), ['log', '--no-merges', '--first-parent', '--no-renames', '--name-only', '--pretty=format:', '-z', 'h1..h2'])
})

test('сбой диффа от прошлого ревью открывает полный диф с предупреждением', async () => {
  const git: GitFn = args => (args[0] === 'diff' && args.includes('--') ? { code: 1, stdout: '' } : gitOk(args))
  const h = harness({ files: config(), git, data: { reviews: { 42: [mine()] } } })
  const result = await prepared(h)
  assert.equal(result.mode, 'full')
  assert.match(result.warnings.join('\n'), /открыт полный диф/)
  assert.equal(h.calls.written['tmp/drafts/pr-42.patch'], PATCH)
})

test('U33: влитый main без авторских изменений даёт пустой диф с предупреждением', async () => {
  const git: GitFn = args => (args[0] === 'log' ? { code: 0, stdout: '' } : gitOk(args))
  const h = harness({ files: config(), git, data: { reviews: { 42: [mine()] } } })
  const result = await prepared(h)
  assert.equal(result.mode, 'incremental')
  assert.match(result.warnings.join('\n'), /отбор повторного ревью пуст/)
  assert.equal(h.calls.written['tmp/drafts/pr-42.patch'], '')
  assert.equal(diffs(h).length, 1)
})

test('U34: при --full треды подкладываются тоже', async () => {
  const threads = [
    thread({ id: '11:src/a.ts:2', path: 'src/a.ts', line: 2, comments: [comment({ author: 'me', body: 'Тут null' })] }),
    thread({ id: '11:src/b.ts:9', path: 'src/b.ts', line: 9, comments: [comment({ author: 'me', body: 'Нет в дифе' })] }),
  ]
  const result = await prepared(harness({ files: config(), git: gitOk, data: { reviews: { 42: [mine()] }, threads: { 42: { threads, general: [] } } } }), '--full')
  assert.equal(result.mode, 'full')
  assert.equal(result.seeds.length, 1)
  assert.match(result.seeds[0].text, /Тут null/)
})

test('файл обсуждения без новых изменений не показывается', async () => {
  const git: GitFn = args => (args[0] === 'log' ? { code: 0, stdout: '' } : gitOk(args))
  const h = withThreads(git, ownThread(2, 'h2'))
  await prepared(h)
  assert.equal(h.calls.written['tmp/drafts/pr-42.patch'], '')
})

test("--full показывает все файлы независимо от отбора повторного ревью", async () => {
  const git: GitFn = args => args[0] === "log" ? { code: 0, stdout: "src/a.ts\0" } : gitOk(args)
  const h = harness({ files: config(), git, data: { reviews: { 42: [mine()] } } })
  const result = await prepared(h, "--full") as Prepared & { hiddenByReview: string[] }
  assert.deepEqual(result.hiddenByReview, [])
  assert.equal(h.calls.written["tmp/drafts/pr-42.patch"], h.calls.written["tmp/drafts/pr-42-full.patch"])
})

test('в предупреждении о замечании вне диффа указана строка head', async () => {
  const result = await prepared(withThreads(shifted('@@ -0,0 +1,40 @@'), ownThread(2, 'h1')))
  assert.match(result.warnings.join('\n'), /вне показанного диффа: src\/a\.ts:42$/m)
})
