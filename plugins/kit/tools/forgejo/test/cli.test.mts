import { test } from 'node:test'
import assert from 'node:assert/strict'
import { run } from '../cli/run.mts'
import { digestOf } from '../cli/preview.mts'
import { parseReplies } from '../cli/draft.mts'
import { PublishUnknownError } from '../src/types.mts'
import { fakeProvider } from './fake.mts'
import type { FakeData } from './fake.mts'
import { comment, pull, review, thread } from './helpers.mts'

const DRAFT = { verdict: 'request-changes', body: 'Итог', comments: [{ path: 'src/a.ts', line: 5, body: 'Тут null' }] }
const REPLIES = [{ threadId: '11:src/a.ts:7', body: 'Исправил' }, { threadId: '12:src/b.ts:3', body: 'Принято' }]
const reviewDigest = () => digestOf(42, { action: 'review', draft: DRAFT as never })
const replyDigest = () => digestOf(42, { action: 'reply', replies: parseReplies(JSON.stringify(REPLIES)) })

function harness(data: Partial<FakeData> = {}, files: Record<string, string> = {}, env: Record<string, string> = { FORGEJO_TOKEN: 'SECRET' }) {
  const fake = fakeProvider({ me: 'me', pulls: [pull({ number: 42 })], ...data })
  const out: string[] = []
  const err: string[] = []
  const created = { count: 0 }
  const io = {
    env: (name: string) => env[name],
    remoteUrl: () => 'git@git.example.org:team/app.git',
    readFile: (path: string) => {
      if (!(path in files)) throw new Error(`ENOENT ${path}`)
      return files[path]
    },
    out: (text: string) => { out.push(text) },
    err: (text: string) => { err.push(text) },
    createProvider: () => {
      created.count++
      return fake
    },
  }
  const exec = (...argv: string[]) => run(argv, io)
  return { fake, out, err, created, exec }
}

test('U49: команды чтения печатают JSON в stdout и завершаются кодом 0', async () => {
  const h = harness({ pulls: [pull({ number: 42 }), pull({ number: 7, state: 'closed' })] })
  const json = async (...argv: string[]) => {
    h.out.length = 0
    assert.equal(await h.exec(...argv), 0)
    return JSON.parse(h.out.join('\n'))
  }
  assert.deepEqual((await json('pr', 'list')).map((item: { number: number }) => item.number), [42])
  assert.deepEqual((await json('pr', 'list', '--state', 'closed')).map((item: { number: number }) => item.number), [7])
  assert.equal((await json('pr', 'get', '42')).pullRef, 'refs/pull/42/head')
  assert.deepEqual(await json('pr', 'reviews', '42'), [])
  assert.deepEqual(await json('pr', 'threads', '42'), { threads: [], general: [] })
  assert.deepEqual(await json('whoami'), { login: 'me' })
  assert.deepEqual(h.err, [])
})

test('U50: pr dashboard --format json группирует PR на «требует действия» и «ждёт других»', async () => {
  const h = harness({ pulls: [pull({ number: 1 }), pull({ number: 2 })], reviews: { 2: [review()] } })
  assert.equal(await h.exec('pr', 'dashboard', '--format', 'json'), 0)
  const result = JSON.parse(h.out.join('\n'))
  assert.deepEqual([result.due.map((row: { number: number }) => row.number), result.waiting.map((row: { number: number }) => row.number), result.truncated], [[1], [2], false])
})

test('U50a: pr dashboard по умолчанию печатает готовый markdown с двумя группами', async () => {
  const h = harness({ pulls: [pull({ number: 1 }), pull({ number: 2 })], reviews: { 2: [review()] } })
  assert.equal(await h.exec('pr', 'dashboard'), 0)
  const text = h.out.join('\n')
  assert.match(text, /^Требует вашего действия \(1\)\n\n\| PR \|/)
  assert.match(text, /\n\nЖдёт других \(1\)\n/)
})

test('U50b: pr dashboard --format xml — ошибка использования', async () => {
  const h = harness({ pulls: [] })
  assert.equal(await h.exec('pr', 'dashboard', '--format', 'xml'), 2)
})

test('U51: pr feedback N печатает замечания; без замечаний — пустой список', async () => {
  const withThread = thread({ id: '11:src/a.ts:5', comments: [comment({ reviewId: '11', path: 'src/a.ts', line: 5, commitSha: 'h2' })] })
  const h = harness({ pulls: [pull({ number: 42, author: 'me' }), pull({ number: 43, author: 'me' })], threads: { 42: { threads: [withThread], general: [] } } })
  assert.equal(await h.exec('pr', 'feedback', '42'), 0)
  const [item] = JSON.parse(h.out.join('\n'))
  assert.deepEqual([item.path, item.position, item.author, item.stale, item.disagree], ['src/a.ts', 5, 'alice', false, false])
  h.out.length = 0
  assert.equal(await h.exec('pr', 'feedback', '43'), 0)
  assert.deepEqual(JSON.parse(h.out.join('\n')), [])
})

test('U52: pr review без --confirm — dry-run, ничего не публикует', async () => {
  const h = harness({}, { 'draft.json': JSON.stringify(DRAFT) })
  assert.equal(await h.exec('pr', 'review', '42', '--file', 'draft.json'), 0)
  const text = h.out.join('\n')
  assert.ok(text.includes(`> ${DRAFT.body}`), text)
  for (const comment of DRAFT.comments) assert.ok(text.includes(`${comment.path}:${comment.line}`) && text.includes(`> ${comment.body}`), text)
  assert.ok(text.includes(`--confirm --digest ${reviewDigest()}`), text)
  assert.equal(h.fake.published.length, 0)
})

test('U52a: pr review --confirm без --digest или с чужим — код 2, ничего не публикует', async () => {
  const h = harness({}, { 'draft.json': JSON.stringify(DRAFT) })
  assert.equal(await h.exec('pr', 'review', '42', '--file', 'draft.json', '--confirm'), 2)
  assert.equal(await h.exec('pr', 'review', '42', '--file', 'draft.json', '--confirm', '--digest', 'wrong'), 2)
  assert.match(h.err.join('\n'), /--digest/)
  assert.equal(h.fake.published.length, 0)
})

test('U52b: правка файла после dry-run меняет отпечаток и блокирует публикацию', async () => {
  const h = harness({}, { 'draft.json': JSON.stringify({ ...DRAFT, body: 'другой текст' }) })
  assert.equal(await h.exec('pr', 'review', '42', '--file', 'draft.json', '--confirm', '--digest', reviewDigest()), 2)
  assert.equal(h.fake.published.length, 0)
})

test('U53: pr review --confirm публикует и печатает url', async () => {
  const h = harness({}, { 'draft.json': JSON.stringify(DRAFT) })
  assert.equal(await h.exec('pr', 'review', '42', '--file', 'draft.json', '--confirm', '--digest', reviewDigest()), 0)
  assert.deepEqual(h.fake.published, [{ number: 42, draft: DRAFT }])
  assert.equal(JSON.parse(h.out.join('\n')).url, 'fake://42/review/1')
})

test('U54: невалидный черновик ревью отклоняется кодом 2 до публикации', async () => {
  const cases: Array<[string, string]> = [
    [JSON.stringify({ ...DRAFT, verdict: 'merge' }), 'verdict'],
    [JSON.stringify({ ...DRAFT, comments: [{ line: 5, body: 'x' }] }), 'path'],
    [JSON.stringify({ ...DRAFT, comments: [{ path: 'a.ts', line: '5', body: 'x' }] }), 'line'],
    ['не json', 'не JSON'],
  ]
  for (const [text, fragment] of cases) {
    for (const flags of [[], ['--confirm', '--digest', 'x']]) {
      const h = harness({}, { 'draft.json': text })
      assert.equal(await h.exec('pr', 'review', '42', '--file', 'draft.json', ...flags), 2)
      assert.ok(h.err.join('\n').includes(fragment), `${fragment}: ${h.err.join('\n')}`)
      assert.equal(h.fake.published.length, 0)
    }
  }
})

test('U55: pr reply без --confirm — dry-run, с --confirm — публикация', async () => {
  const h = harness({}, { 'replies.json': JSON.stringify(REPLIES) })
  assert.equal(await h.exec('pr', 'reply', '42', '--file', 'replies.json'), 0)
  const text = h.out.join('\n')
  for (const reply of REPLIES) assert.ok(text.includes(`> ${reply.body}`), text)
  assert.ok(text.includes(`--confirm --digest ${replyDigest()}`), text)
  assert.equal(h.fake.replied.length, 0)
  assert.equal(await h.exec('pr', 'reply', '42', '--file', 'replies.json', '--confirm'), 2)
  assert.equal(h.fake.replied.length, 0)
  assert.equal(await h.exec('pr', 'reply', '42', '--file', 'replies.json', '--confirm', '--digest', replyDigest()), 0)
  assert.deepEqual(h.fake.replied, [{ number: 42, replies: REPLIES }])
})

test('U56: невалидный файл ответов отклоняется кодом 2', async () => {
  const cases: Array<[string, string]> = [
    ['{"body":"x"}', 'массив'],
    ['[]', 'массив'],
    ['[{"threadId":"11:a.ts:1"}]', 'body'],
    // Общий комментарий и тело ревью — контекст: реплая без привязки к треду и с цитатой быть не может.
    ['[{"body":"ок"}]', 'threadId обязателен'],
    ['[{"threadId":"","body":"ок"}]', 'threadId'],
    ['[{"threadId":"11:a.ts:1","body":"ок","quote":"Когда?"}]', 'quote не поддерживается'],
  ]
  for (const [text, fragment] of cases) {
    for (const flags of [[], ['--confirm', '--digest', 'x']]) {
      const h = harness({}, { 'replies.json': text })
      assert.equal(await h.exec('pr', 'reply', '42', '--file', 'replies.json', ...flags), 2)
      assert.ok(h.err.join('\n').includes(fragment), `${fragment}: ${h.err.join('\n')}`)
      assert.equal(h.fake.replied.length, 0)
    }
  }
})

test('U57: неизвестная команда и отсутствие номера или --file — код 2 с подсказкой', async () => {
  for (const argv of [[], ['pr', 'unknown'], ['pr', 'get'], ['pr', 'review', '42']]) {
    const h = harness()
    assert.equal(await h.exec(...argv), 2, argv.join(' '))
    assert.ok(h.err.join('\n').includes('Использование'))
  }
})

test('U58: неизвестный статус публикации — код 3', async () => {
  const h = harness({ publishReviewError: new PublishUnknownError('POST: сеть; статус публикации неизвестен — проверьте PR 42 перед повтором') }, { 'draft.json': JSON.stringify(DRAFT) })
  assert.equal(await h.exec('pr', 'review', '42', '--file', 'draft.json', '--confirm', '--digest', reviewDigest()), 3)
  assert.match(h.err.join('\n'), /статус публикации неизвестен/)
  const replies = harness({ publishRepliesError: new PublishUnknownError('статус публикации неизвестен — проверьте PR 42') }, { 'replies.json': JSON.stringify(REPLIES) })
  assert.equal(await replies.exec('pr', 'reply', '42', '--file', 'replies.json', '--confirm', '--digest', replyDigest()), 3)
  assert.match(replies.err.join('\n'), /статус публикации неизвестен/)
})

test('U59: остальные ошибки — код 1; токен не попадает в вывод', async () => {
  const h = harness({ publishReviewError: new Error('HTTP 500 echo SECRET') }, { 'draft.json': JSON.stringify(DRAFT) })
  assert.equal(await h.exec('pr', 'review', '42', '--file', 'draft.json', '--confirm', '--digest', reviewDigest()), 1)
  assert.ok(!`${h.out.join('')}${h.err.join('')}`.includes('SECRET'))
})

test('U60: токен не принимается флагом', async () => {
  const h = harness({}, {}, {})
  assert.equal(await h.exec('pr', 'list', '--token', 'X'), 2)
  assert.match(h.err.join('\n'), /неизвестный флаг --token/)
  assert.equal(h.created.count, 0)
})

test('U63: pr files печатает список файлов PR', async () => {
  const h = harness({ files: { 42: ['docs/a/roadmap-state.json'] } })
  assert.equal(await h.exec('pr', 'files', '42'), 0)
  assert.deepEqual(JSON.parse(h.out.join('\n')), ['docs/a/roadmap-state.json'])
})

test('U70: pr route печатает действие для PR', async () => {
  const h = harness({ pulls: [pull({ number: 42 })], reviews: { 42: [review()] } })
  assert.equal(await h.exec('pr', 'route', '42'), 0)
  const result = JSON.parse(h.out.join('\n'))
  assert.deepEqual([result.action, result.baseRef, result.stackParent], ['merge', 'main', null])
})

test('U73: pr merge без --confirm — dry-run, ничего не вливает', async () => {
  const h = harness({ pulls: [pull({ number: 42 })], reviews: { 42: [review()] } })
  assert.equal(await h.exec('pr', 'merge', '42'), 0)
  assert.deepEqual(JSON.parse(h.out.join('\n')), { dryRun: true, action: 'merge', pull: 42, base: 'main', method: 'merge', ci: 'none' })
  assert.deepEqual(h.fake.merged, [])
})

test('U74: pr merge --confirm --method squash вливает PR', async () => {
  const h = harness({ pulls: [pull({ number: 42 })], reviews: { 42: [review()] } })
  assert.equal(await h.exec('pr', 'merge', '42', '--method', 'squash', '--confirm'), 0)
  assert.deepEqual(h.fake.merged, [{ number: 42, method: 'squash', headSha: 'h2' }])
  assert.deepEqual(JSON.parse(h.out.join('\n')), { merged: true, pull: 42, method: 'squash', stackOpen: [] })
})

test('U75: pr merge --confirm отдаёт открытые PR стека выше слитого, в том числе дальние', async () => {
  const h = harness({ pulls: [pull({ number: 42, headRef: 'a' }), pull({ number: 43, headRef: 'b', baseRef: 'a' }), pull({ number: 44, headRef: 'c', baseRef: 'b' }), pull({ number: 50, headRef: 'x' })], reviews: { 42: [review()] } })
  assert.equal(await h.exec('pr', 'merge', '42', '--confirm'), 0)
  assert.deepEqual(JSON.parse(h.out.join('\n')).stackOpen, [43, 44])
})

test('U75a: stackOpen содержит только PR той же задачи, остальные пропускаются (цепочку проходим через них)', async () => {
  const h = harness({
    pulls: [
      pull({ number: 333, headRef: 'ACD-235-a', title: 'ACD-235: a' }),
      pull({ number: 334, headRef: 'ACD-236-b', baseRef: 'ACD-235-a', title: 'ACD-236: b' }),
      pull({ number: 336, headRef: 'ACD-237-c', baseRef: 'ACD-236-b', title: 'ACD-237: c' }),
      pull({ number: 344, headRef: 'docs', baseRef: 'ACD-237-c', title: 'docs' }),
      pull({ number: 345, headRef: 'ACD-235-d', baseRef: 'docs', title: 'ACD-235: d' }),
    ],
    reviews: { 333: [review()] },
  })
  assert.equal(await h.exec('pr', 'merge', '333', '--confirm'), 0)
  assert.deepEqual(JSON.parse(h.out.join('\n')).stackOpen, [345])
})

test('U75: pr merge отказывает, если PR сейчас нельзя влить', async () => {
  const notReady = harness({ pulls: [pull({ number: 42 })] })
  assert.equal(await notReady.exec('pr', 'merge', '42', '--confirm'), 1)
  assert.match(notReady.err.join('\n'), /нельзя влить/)
  const stacked = harness({ pulls: [pull({ number: 41, headRef: 'a' }), pull({ number: 42, headRef: 'b', baseRef: 'a' })], reviews: { 42: [review()] } })
  assert.equal(await stacked.exec('pr', 'merge', '42', '--confirm'), 1)
  assert.match(stacked.err.join('\n'), /сначала влейте #41/)
  assert.deepEqual([...notReady.fake.merged, ...stacked.fake.merged], [])
})

test('U76: pr merge с неизвестным --method — код 2', async () => {
  const h = harness({ pulls: [pull({ number: 42 })], reviews: { 42: [review()] } })
  assert.equal(await h.exec('pr', 'merge', '42', '--method', 'fast', '--confirm'), 2)
  assert.deepEqual(h.fake.merged, [])
})

test('U115: pr merge --no-approval --confirm вливает PR без апрува и с открытыми диалогами, если пользователь владелец', async () => {
  const h = harness({ admin: true, pulls: [pull({ number: 42 })], threads: { 42: { threads: [thread({ comments: [comment()] })], general: [] } } })
  assert.equal(await h.exec('pr', 'merge', '42', '--no-approval', '--confirm'), 0)
  assert.deepEqual(h.fake.merged, [{ number: 42, method: 'merge', headSha: 'h2', force: true }])
  assert.deepEqual(JSON.parse(h.out.join('\n')), { merged: true, pull: 42, method: 'merge', stackOpen: [] })
})

test('U116: pr merge --no-approval без --confirm — dry-run с noApproval, ничего не вливает', async () => {
  const h = harness({ admin: true, pulls: [pull({ number: 42 })] })
  assert.equal(await h.exec('pr', 'merge', '42', '--no-approval'), 0)
  assert.deepEqual(JSON.parse(h.out.join('\n')), { dryRun: true, action: 'merge', pull: 42, base: 'main', method: 'merge', ci: 'none', noApproval: true })
  assert.deepEqual(h.fake.merged, [])
})

test('U117: pr merge --no-approval не владельцу — отказ с кодом 1, мердж не вызывается, в том числе в dry-run', async () => {
  for (const argv of [['pr', 'merge', '42', '--no-approval', '--confirm'], ['pr', 'merge', '42', '--no-approval']]) {
    const h = harness({ admin: false, pulls: [pull({ number: 42 })] })
    assert.equal(await h.exec(...argv), 1)
    assert.match(h.err.join('\n'), /только владельцу репозитория/)
    assert.deepEqual(h.fake.merged, [])
    assert.deepEqual(h.out, [])
  }
})

test('U118: pr merge --no-approval по-прежнему блокируют конфликт, красный CI, запрос изменений и родитель в стеке', async () => {
  const cases: Array<[string, Partial<FakeData>, RegExp]> = [
    ['конфликт', { pulls: [pull({ number: 42, conflicted: true })] }, /нельзя влить/],
    ['красный CI', { pulls: [pull({ number: 42 })], ci: { h2: { state: 'failure', failed: ['build'] } } }, /нельзя влить/],
    ['запрос изменений', { pulls: [pull({ number: 42 })], reviews: { 42: [review({ author: 'carol', state: 'changes' })] } }, /нельзя влить/],
    ['родитель в стеке', { pulls: [pull({ number: 41, headRef: 'a' }), pull({ number: 42, headRef: 'b', baseRef: 'a' })] }, /сначала влейте #41/],
  ]
  for (const [name, data, message] of cases) {
    const h = harness({ admin: true, ...data })
    assert.equal(await h.exec('pr', 'merge', '42', '--no-approval', '--confirm'), 1, name)
    assert.match(h.err.join('\n'), message, name)
    assert.deepEqual(h.fake.merged, [], name)
  }
})

test('U122: pr merge --confirm вливает принудительно, если мешает только отставшая ветка', async () => {
  const h = harness({ admin: true, outdated: true, pulls: [pull({ number: 42 })], reviews: { 42: [review()] } })
  assert.equal(await h.exec('pr', 'merge', '42', '--confirm'), 0)
  assert.deepEqual(h.fake.merged, [{ number: 42, method: 'merge', headSha: 'h2', force: true }])
  assert.deepEqual(JSON.parse(h.out.join('\n')), { merged: true, pull: 42, method: 'merge', forced: 'outdated', stackOpen: [] })
})

test('U123: отставшую ветку не вливают принудительно не-администратору и при защищённых файлах', async () => {
  const cases: Array<[Partial<FakeData>, RegExp]> = [
    [{ admin: false }, /администратор/],
    [{ admin: true, protectedFiles: true }, /защищённые файлы/],
  ]
  for (const [data, message] of cases) {
    const h = harness({ outdated: true, pulls: [pull({ number: 42 })], reviews: { 42: [review()] }, ...data })
    assert.equal(await h.exec('pr', 'merge', '42', '--confirm'), 1)
    assert.match(h.err.join('\n'), message)
    assert.deepEqual(h.fake.merged, [])
  }
})

test('U54a: request-changes без общего текста отклоняется кодом 2 ещё в dry-run', async () => {
  for (const body of ['', '  ']) {
    const h = harness({}, { 'draft.json': JSON.stringify({ ...DRAFT, body }) })
    assert.equal(await h.exec('pr', 'review', '42', '--file', 'draft.json'), 2)
    assert.match(h.err.join('\n'), /request-changes/)
    assert.equal(h.fake.published.length, 0)
  }
  const approve = harness({}, { 'draft.json': JSON.stringify({ verdict: 'approve', body: '', comments: [] }) })
  assert.equal(await approve.exec('pr', 'review', '42', '--file', 'draft.json'), 0)
})

test('U54b: --head-sha входит в отпечаток; смена head после prepare блокирует публикацию', async () => {
  const files = { 'draft.json': JSON.stringify(DRAFT) }
  const current = harness({ pulls: [pull({ number: 42, headSha: 'h2' })] }, files)
  assert.equal(await current.exec('pr', 'review', '42', '--file', 'draft.json', '--head-sha', 'h2'), 0)
  const digest = digestOf(42, { action: 'review', draft: DRAFT as never, headSha: 'h2' })
  assert.ok(current.out.join('\n').includes(`--digest ${digest}`))
  assert.equal(await current.exec('pr', 'review', '42', '--file', 'draft.json', '--head-sha', 'h2', '--confirm', '--digest', digest), 0)
  assert.equal(current.fake.published.length, 1)

  const moved = harness({ pulls: [pull({ number: 42, headSha: 'h3' })] }, files)
  assert.equal(await moved.exec('pr', 'review', '42', '--file', 'draft.json', '--head-sha', 'h2', '--confirm', '--digest', digest), 2)
  assert.match(moved.err.join('\n'), /head PR изменился/)
  assert.equal(moved.fake.published.length, 0)
})

test('A13: порог из dev-conventions действует в dashboard, route и merge', async () => {
  const h = harness({ pulls: [pull({ number: 42, author: 'me' })], reviews: { 42: [review({ author: 'alice' })] } }, { '.claude/dev-conventions.json': '{"review":{"requiredApprovals":2}}' })
  assert.equal(await h.exec('pr', 'dashboard'), 0)
  assert.match(h.out.join('\n'), /ждём ревью.*1\/2 ✅/)
  h.out.length = 0
  assert.equal(await h.exec('pr', 'route', '42'), 0)
  assert.equal(JSON.parse(h.out.join('\n')).action, 'overview')
  assert.equal(await h.exec('pr', 'merge', '42', '--confirm'), 1)
  assert.deepEqual(h.fake.merged, [])
})
