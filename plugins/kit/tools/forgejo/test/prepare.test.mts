import { test } from 'node:test'
import assert from 'node:assert/strict'
import { config, gitOk, harness, HIDE, PATCH } from './session-harness.mts'
import { comment, review, thread } from './helpers.mts'

interface HistoryResult {
  history: {
    status: string
    errors: string[]
    threads: Array<{ position: string; comments: Array<{ body: string }> }>
    general: Array<{ body: string }>
    reviews: Array<{ author: string; state: string }>
  }
}

test('история сохраняет чужой тред с ответом ревьюера вне патча', async () => {
  const conversation = thread({ path: 'src/old.ts', line: 99, resolved: true, comments: [
    comment({ author: 'bob', body: 'Причина' }), comment({ author: 'me', body: 'Проверьте' }), comment({ author: 'bob', body: 'Не исправлено' }),
  ] })
  const h = harness({ files: config(), git: gitOk, data: { threads: { 42: { threads: [conversation], general: [] } } } })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42'), 0)
  const result = h.json() as { history: { status: string; threads: Array<{ comments: Array<{ body: string }> }> } }
  assert.equal(result.history.status, 'complete')
  assert.deepEqual(result.history.threads[0].comments.map(item => item.body), ['Причина', 'Проверьте', 'Не исправлено'])
})

interface Prepared {
  headSha: string
  mode: string
  contextReduced: boolean
  title: string
  patchPath: string
  warnings: string[]
  head: { ref: string; sha: string; switched: boolean; branch: string | null }
  hidden: Array<{ path: string; category: string }>
}

test('U19: дифф строится локальным git с контекстом между merge-base и head PR', async () => {
  const h = harness({ files: config(), git: gitOk })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42'), 0)
  assert.deepEqual(h.calls.git.find(args => args[0] === 'diff'), ['diff', '-U15', 'mb1', 'h2'])
  assert.ok(h.calls.git.some(args => args[0] === 'fetch' && args[2] === 'refs/pull/42/head'))
  assert.equal(h.calls.written['tmp/drafts/pr-42.patch'], PATCH)
})

test('U20: размер контекста задаётся настройкой review.context', async () => {
  const h = harness({ files: config({ review: { context: 5 } }), git: gitOk })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42'), 0)
  assert.deepEqual(h.calls.git.find(args => args[0] === 'diff'), ['diff', '-U5', 'mb1', 'h2'])
})

test('U21: если локальный дифф недоступен, берётся серверный и отмечается сокращённый контекст', async () => {
  const h = harness({ files: config(), git: args => (args[0] === 'fetch' ? { code: 1, stdout: '' } : gitOk(args)), data: { diffs: { 42: PATCH } } })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42'), 0)
  const result = h.json() as Prepared
  assert.equal(result.contextReduced, true)
  assert.equal(h.calls.written['tmp/drafts/pr-42.patch'], PATCH)
})

test('U22: результат подготовки содержит headSha PR и заголовок со счётчиком скрытого', async () => {
  const h = harness({ files: config(HIDE), git: gitOk })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42'), 0)
  const result = h.json() as Prepared
  assert.equal(result.headSha, 'h2')
  assert.match(result.title, /скрыто файлов: 2/)
})

test('U23: --show <категория> возвращает файлы этой категории в патч', async () => {
  const h = harness({ files: config(HIDE), git: gitOk })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42', '--show', 'tests'), 0)
  const result = h.json() as Prepared
  assert.deepEqual(result.hidden, [{ path: 'docs/guide.md', category: 'docs' }])
  const written = h.calls.written['tmp/drafts/pr-42.patch']
  assert.ok(written.includes('src/a.spec.ts'))
  assert.ok(!written.includes('docs/guide.md'))
})

test('--show roadmap оставляет дорожную карту видимой при скрытых документах', async () => {
  const patch = PATCH.replaceAll('docs/guide.md', 'docs/feature/roadmap.md')
  const settings = { review: { hide: { docs: ['docs/**'], roadmap: ['docs/**/roadmap.md'] } } }
  const h = harness({ files: config(settings), git: args => args[0] === 'diff' ? { code: 0, stdout: patch } : gitOk(args) })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42', '--show', 'roadmap'), 0)
  assert.ok(h.calls.written['tmp/drafts/pr-42.patch'].includes('docs/feature/roadmap.md'))
})

test('U147: --checkout на чистом дереве с другой ветки переключает на head PR', async () => {
  const h = harness({ files: config(), git: args => {
    if (args[0] === 'status') return { code: 0, stdout: '' }
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { code: 0, stdout: 'pr-dashboard\n' }
    if (args[0] === 'checkout') return { code: 0, stdout: '' }
    return gitOk(args)
  } })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42', '--checkout'), 0)
  assert.ok(h.calls.git.some(args => JSON.stringify(args) === JSON.stringify(['checkout', '-B', 'feature', 'FETCH_HEAD'])))
  assert.deepEqual((h.json() as Prepared).head, { ref: 'feature', sha: 'h2', switched: true, branch: 'feature' })
})

test('U148: --checkout не трогает дерево, если уже на head PR', async () => {
  const h = harness({ files: config(), git: args => {
    if (args[0] === 'status') return { code: 0, stdout: '' }
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { code: 0, stdout: 'feature\n' }
    return gitOk(args)
  } })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42', '--checkout'), 0)
  assert.ok(!h.calls.git.some(args => args[0] === 'checkout'))
  assert.deepEqual((h.json() as Prepared).head, { ref: 'feature', sha: 'h2', switched: false, branch: 'feature' })
})

test('U149: --checkout на грязном дереве — warning, без переключения', async () => {
  const h = harness({ files: config(), git: args => (args[0] === 'status' ? { code: 0, stdout: ' M src/a.ts\n' } : gitOk(args)) })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42', '--checkout'), 0)
  assert.ok(!h.calls.git.some(args => args[0] === 'checkout'))
  const result = h.json() as Prepared
  assert.equal(result.head.switched, false)
  assert.ok(result.warnings.some(warning => /грязное рабочее дерево/.test(warning)))
})

test('U150: --checkout с отказом git (ветка в другом worktree) — warning, выход 0', async () => {
  const h = harness({ files: config(), git: args => {
    if (args[0] === 'status') return { code: 0, stdout: '' }
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { code: 0, stdout: 'pr-dashboard\n' }
    if (args[0] === 'checkout') return { code: 1, stdout: '' }
    return gitOk(args)
  } })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42', '--checkout'), 0)
  const result = h.json() as Prepared
  assert.deepEqual(result.head, { ref: 'feature', sha: 'h2', switched: false, branch: 'pr-dashboard' })
  assert.ok(result.warnings.some(warning => /не удалось переключиться/.test(warning)))
})

test('U151: без --checkout поведение не меняется: ни status, ни checkout, head в выводе', async () => {
  const h = harness({ files: config(), git: gitOk })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42'), 0)
  assert.ok(!h.calls.git.some(args => args[0] === 'checkout' || args[0] === 'status'))
  assert.deepEqual((h.json() as Prepared).head, { ref: 'feature', sha: 'h2', switched: false, branch: null })
})

test('U152: --checkout при недоступном локальном git (серверный диф) — warning без переключения', async () => {
  const h = harness({ files: config(), git: args => (args[0] === 'fetch' ? { code: 1, stdout: '' } : gitOk(args)), data: { diffs: { 42: PATCH } } })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42', '--checkout'), 0)
  assert.ok(!h.calls.git.some(args => args[0] === 'checkout'))
  const result = h.json() as Prepared
  assert.equal(result.head.switched, false)
  assert.ok(result.warnings.some(warning => /git недоступен/.test(warning)))
})

test('U24: недоступный Forgejo при подготовке — код 1 и русское сообщение', async () => {
  const h = harness({ files: config(), git: gitOk, data: { pulls: [] } })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42'), 1)
  assert.match(h.err.join('\n'), /не найден/)
  assert.deepEqual(Object.keys(h.calls.written), [])
})

test('prepare прерывается, если полученный Git head отличается от версии PR', async () => {
  const h = harness({ files: config(), git: args => args[0] === 'rev-parse' ? { code: 0, stdout: 'h3\n' } : gitOk(args) })
  assert.equal(await h.exec('pr', 'session', 'prepare', '42'), 1)
  assert.match(h.err.join('\n'), /ветка PR обновилась/)
  assert.deepEqual(Object.keys(h.calls.written), [])
})

test("устаревшая позиция остаётся в истории и не создаёт привязанную заметку", async () => {
  const old = thread({ path: "src/a.ts", line: 2, commitSha: "h1", comments: [comment({ author: "me" })] })
  const h = harness({ files: config(), git: gitOk, data: { threads: { 42: { threads: [old], general: [] } } } })
  assert.equal(await h.exec("pr", "session", "prepare", "42"), 0)
  const result = h.json() as HistoryResult & { seeds: unknown[] }
  assert.equal(result.history.threads[0].position, "outdated")
  assert.deepEqual(result.seeds, [])
})

test("неполная история сохраняет все потенциально связанные обсуждения и полный дифф", async () => {
  const threads = [thread({ path: "src/a.ts", comments: [comment({ author: "bob", body: "Причина" })] }), thread({ path: "src/a.ts", comments: [comment({ author: "me", body: "Ответ" })] })]
  const h = harness({ files: config(), git: gitOk, data: { reviews: { 42: [review({ commitSha: "h1" })] }, history: { 42: { status: "partial", errors: ["связь обсуждения неизвестна"], reviews: [review({ commitSha: "h1" })], threads, general: [] } } } })
  assert.equal(await h.exec("pr", "session", "prepare", "42"), 0)
  const result = h.json() as HistoryResult & { hiddenByReview: string[] }
  assert.equal(result.history.status, "partial")
  assert.deepEqual(result.history.threads.map(t => t.comments[0].body), ["Причина", "Ответ"])
  assert.deepEqual(result.hiddenByReview, [])
})

test("изменение head перед записью прерывает подготовку без записи патчей", async () => {
  const h = harness({ files: config(), git: gitOk })
  const getPull = h.fake.getPull
  let calls = 0
  h.fake.getPull = async number => ({ ...await getPull(number), headSha: ++calls === 1 ? "h2" : "h3" })
  assert.equal(await h.exec("pr", "session", "prepare", "42"), 1)
  assert.match(h.err.join("\n"), /ветка PR обновилась/)
  assert.deepEqual(h.calls.written, {})
})
