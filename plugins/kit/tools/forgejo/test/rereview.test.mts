import { test } from 'node:test'
import assert from 'node:assert/strict'
import { comment, review, thread } from './helpers.mts'
import { A_TS, config, gitOk, harness } from './session-harness.mts'
import type { GitFn } from './session-harness.mts'

interface Prepared {
  mode: string
  baseSha: string | null
  title: string
  warnings: string[]
  threads: Array<{ id: string; state: string; authorReply: string | null }>
  seeds: Array<{ filePath: string; lineStart: number; side: string; source: string; text: string }>
}

const mine = (over: Parameters<typeof review>[0] = {}) => review({ author: 'me', state: 'changes', commitSha: 'h1', submittedAt: '2026-10-01T10:00:00Z', ...over })
const prepared = async (h: ReturnType<typeof harness>, ...extra: string[]): Promise<Prepared> => {
  assert.equal(await h.exec('pr', 'session', 'prepare', '42', ...extra), 0)
  return h.json() as Prepared
}

test('повторное ревью показывает полный дифф затронутого файла', async () => {
  const git: GitFn = args => args[0] === 'log' ? { code: 0, stdout: 'src/a.ts\0' } : gitOk(args)
  const h = harness({ files: config(), git, data: { reviews: { 42: [mine()] } } })
  const result = await prepared(h) as Prepared & { hiddenByReview: string[] }
  assert.equal(h.calls.written['tmp/drafts/pr-42.patch'], A_TS)
  assert.ok(h.calls.git.some(args => JSON.stringify(args) === JSON.stringify(['diff', '-U15', 'mb1', 'h2'])))
  assert.ok(result.hiddenByReview.includes('src/a.spec.ts'))
})

test('U25: при прошлом ревью на другом коммите диф строится от него', async () => {
  const h = harness({ files: config(), git: gitOk, data: { reviews: { 42: [mine()] } } })
  const result = await prepared(h)
  assert.equal(result.mode, 'incremental')
  assert.equal(result.baseSha, 'h1')
  assert.match(result.title, /полный дифф выбранных файлов/)
  assert.deepEqual(h.calls.git.find(args => args[0] === 'diff'), ['diff', '-U15', 'mb1', 'h2'])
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

test('U31: подкладываются только треды, чьи строки попали в инкрементальный диф', async () => {
  const threads = [
    thread({ id: '11:src/a.ts:2', path: 'src/a.ts', line: 2, comments: [comment({ author: 'me', body: 'Тут null' })] }),
    thread({ id: '11:src/a.ts:50', path: 'src/a.ts', line: 50, comments: [comment({ author: 'me', body: 'Далеко' })] }),
  ]
  const h = harness({ files: config(), git: gitOk, data: { reviews: { 42: [mine()] }, threads: { 42: { threads, general: [] } } } })
  const result = await prepared(h)
  assert.equal(result.seeds.length, 1)
  assert.deepEqual([result.seeds[0].filePath, result.seeds[0].lineStart, result.seeds[0].side, result.seeds[0].source], ['src/a.ts', 2, 'new', 'claude-context'])
  assert.match(result.seeds[0].text, /Тут null/)
  assert.ok(h.calls.written['tmp/drafts/pr-42-seeds.json'])
})

test('U32: инкрементальный диф включает только файлы коммитов ветки, не влитый main', async () => {
  const git: GitFn = args => (args[0] === 'log' ? { code: 0, stdout: 'src/a.ts\0' } : gitOk(args))
  const h = harness({ files: config(), git, data: { reviews: { 42: [mine()] } } })
  const result = await prepared(h)
  assert.equal(result.mode, 'incremental')
  assert.deepEqual(h.calls.git.find(args => args[0] === 'log'), ['log', '--no-merges', '--first-parent', '--name-only', '--pretty=format:', '-z', 'h1..h2'])
  assert.deepEqual(h.calls.git.find(args => args[0] === 'diff'), ['diff', '-U15', 'mb1', 'h2'])
  assert.equal(h.calls.written['tmp/drafts/pr-42.patch'], A_TS)
})

test('U33: влитый main без авторских изменений даёт пустой диф с предупреждением', async () => {
  const git: GitFn = args => (args[0] === 'log' ? { code: 0, stdout: '' } : gitOk(args))
  const h = harness({ files: config(), git, data: { reviews: { 42: [mine()] } } })
  const result = await prepared(h)
  assert.equal(result.mode, 'incremental')
  assert.match(result.warnings.join('\n'), /отбор повторного ревью пуст/)
  assert.equal(h.calls.written['tmp/drafts/pr-42.patch'], '')
  assert.ok(h.calls.git.some(args => args[0] === 'diff'))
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

test("файл обсуждения остаётся видимым без новых коммитов", async () => {
  const git: GitFn = args => args[0] === "log" ? { code: 0, stdout: "" } : gitOk(args)
  const discussions = [thread({ path: "src/a.ts", comments: [comment({ author: "me" })] })]
  const h = harness({ files: config(), git, data: { reviews: { 42: [mine()] }, threads: { 42: { threads: discussions, general: [] } } } })
  const result = await prepared(h) as Prepared & { hiddenByReview: string[] }
  assert.equal(h.calls.written["tmp/drafts/pr-42.patch"], A_TS)
  assert.ok(result.hiddenByReview.includes("src/a.spec.ts"))
})

test("совпадение head сохраняет только файлы прежних обсуждений", async () => {
  const discussions = [thread({ path: "src/a.ts", comments: [comment({ author: "me" })] })]
  const h = harness({ files: config(), git: gitOk, data: { reviews: { 42: [mine({ commitSha: "h2" })] }, threads: { 42: { threads: discussions, general: [] } } } })
  await prepared(h)
  assert.equal(h.calls.written["tmp/drafts/pr-42.patch"], A_TS)
})

test("--full показывает все файлы независимо от отбора повторного ревью", async () => {
  const git: GitFn = args => args[0] === "log" ? { code: 0, stdout: "src/a.ts\0" } : gitOk(args)
  const h = harness({ files: config(), git, data: { reviews: { 42: [mine()] } } })
  const result = await prepared(h, "--full") as Prepared & { hiddenByReview: string[] }
  assert.deepEqual(result.hiddenByReview, [])
  assert.equal(h.calls.written["tmp/drafts/pr-42.patch"], h.calls.written["tmp/drafts/pr-42-full.patch"])
})
