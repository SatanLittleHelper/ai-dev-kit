import { test } from 'node:test'
import assert from 'node:assert/strict'
import { API, READ_ROUTES, USER_KEY, failure, fixture, list, ok, provider, pull, REVIEWS_KEY } from './helpers.mts'
import { loadPr } from '../src/status.mts'

test('U13: getPull отдаёт PR в доменной модели', async () => {
  const { instance } = provider({ [`GET ${API}/pulls/42`]: ok(fixture('pull.json')) })
  assert.deepEqual(await instance.getPull(42), {
    number: 42, title: 'Добавить экспорт', body: 'Экспорт в CSV', author: 'Bob', headRef: 'feature/export', headSha: 'aaa111', baseRef: 'main',
    state: 'open', merged: false, url: 'https://git.example.org/team/app/pulls/42', conflicted: false, updatedAt: '2026-10-02T08:30:00Z', fromFork: false,
  })
})

test('U14: конфликт определяется только у открытого и невлитого PR', async () => {
  const raw = JSON.parse(fixture('pull.json')) as Record<string, unknown>
  const conflicted = async (over: Record<string, unknown>) => {
    const { instance } = provider({ [`GET ${API}/pulls/42`]: ok(JSON.stringify({ ...raw, ...over })) })
    return (await instance.getPull(42)).conflicted
  }
  assert.equal(await conflicted({ mergeable: false }), true)
  assert.equal(await conflicted({ mergeable: true }), false)
  assert.equal(await conflicted({ mergeable: false, state: 'closed' }), false)
  assert.equal(await conflicted({ mergeable: false, merged: true }), false)
})

test('U15: listPulls передаёт состояние и возвращает PR', async () => {
  const raw = JSON.parse(fixture('pull.json')) as Record<string, unknown>
  const { instance, calls } = provider({ [`GET ${API}/pulls?state=closed&page=1&limit=50`]: ok(JSON.stringify([{ ...raw, number: 7, state: 'closed' }, { ...raw, number: 8, state: 'closed' }])) })
  const pulls = await instance.listPulls('closed')
  assert.deepEqual(pulls.map(item => item.number), [7, 8])
  assert.equal(calls.length, 1)
})

test('U16: currentUser кэшируется, а неудача не кэшируется', async () => {
  const { instance } = provider({ [USER_KEY]: [failure(500), ok('{"login":"me"}')] })
  await assert.rejects(instance.currentUser(), /HTTP 500/)
  assert.equal(await instance.currentUser(), 'me')
  assert.equal(await instance.currentUser(), 'me')
})

test('U17: listReviews отбрасывает ревью неизвестного состояния', async () => {
  const { instance } = provider(READ_ROUTES)
  const reviews = await instance.listReviews(42)
  assert.deepEqual(reviews.map(item => [item.id, item.state, item.dismissed]), [['11', 'changes', false], ['12', 'approved', true], ['13', 'pending', false], ['15', 'comment', false]])
})

test('U18: listThreads группирует комментарии по месту и сортирует по времени', async () => {
  const { instance } = provider(READ_ROUTES)
  const { threads } = await instance.listThreads(42)
  assert.deepEqual(threads.map(item => item.id), ['11:src/a.ts:5', '11:src/b.ts:9'])
  assert.deepEqual(threads[0].comments.map(item => item.id), ['100', '101'])
  const comments = JSON.parse(fixture('review-comments-11.json'))
  const repeated = provider({
    ...READ_ROUTES,
    [`GET ${API}/pulls/42/reviews/12/comments`]: ok(JSON.stringify([{ ...comments[2], id: 103, pull_request_review_id: 12, resolver: null }])),
  })
  const separated = (await repeated.instance.listThreads(42)).threads
  assert.deepEqual(separated.map(item => [item.id, item.resolved]), [
    ['11:src/a.ts:5', false], ['11:src/b.ts:9', true], ['12:src/b.ts:9', false],
  ])
})

test('U19: тред считается решённым, если у комментария есть resolver', async () => {
  const { instance } = provider(READ_ROUTES)
  const { threads } = await instance.listThreads(42)
  assert.deepEqual(threads.map(item => item.resolved), [false, true])
})

test('U20: listThreads не запрашивает комментарии ревью неизвестного состояния и отдаёт общие комментарии', async () => {
  const { instance, calls } = provider(READ_ROUTES)
  const { general } = await instance.listThreads(42)
  assert.ok(!calls.some(call => call.url.includes('/reviews/14/comments')))
  assert.deepEqual(general, [{ id: '200', author: 'carol', body: 'Когда релиз?', createdAt: '2026-10-02T09:00:00Z' }])
})

void list
void REVIEWS_KEY

test('U19: listPullFiles отдаёт пути файлов PR и проходит все страницы', async () => {
  const { instance } = provider({
    [`GET ${API}/pulls/42/files?page=1&limit=50`]: ok(JSON.stringify([{ filename: 'docs/a/roadmap-state.json' }, { filename: 'src/x.ts' }]), { 'x-total-count': '2' }),
  })
  assert.deepEqual(await instance.listPullFiles(42), ['docs/a/roadmap-state.json', 'src/x.ts'])
})

test('U78: fromFork — head-репозиторий отличается от base; удалённый форк — тоже форк; без данных о base — не форк', async () => {
  const raw = JSON.parse(fixture('pull.json')) as { head: Record<string, unknown>; base: Record<string, unknown> }
  const fromFork = async (head: unknown, base: unknown) => {
    const body = { ...raw, head: { ...raw.head, repo: head }, base: { ...raw.base, repo: base } }
    const { instance } = provider({ [`GET ${API}/pulls/42`]: ok(JSON.stringify(body)) })
    return (await instance.getPull(42)).fromFork
  }
  assert.equal(await fromFork({ full_name: 'Team/App' }, { full_name: 'team/app' }), false)
  assert.equal(await fromFork({ full_name: 'bob/app' }, { full_name: 'team/app' }), true)
  assert.equal(await fromFork(null, { full_name: 'team/app' }), true)
  assert.equal(await fromFork({ full_name: 'bob/app' }, undefined), false)
})

test('U111: isRepoAdmin читает permissions.admin репозитория и кэширует ответ', async () => {
  const { instance, calls } = provider({ [`GET ${API}`]: ok('{"permissions":{"admin":true,"push":true,"pull":true}}') })
  assert.equal(await instance.isRepoAdmin(), true)
  assert.equal(await instance.isRepoAdmin(), true)
  assert.equal(calls.length, 1)
})

test('U112: isRepoAdmin — false без прав администратора и без поля permissions', async () => {
  assert.equal(await provider({ [`GET ${API}`]: ok('{"permissions":{"admin":false,"push":true}}') }).instance.isRepoAdmin(), false)
  assert.equal(await provider({ [`GET ${API}`]: ok('{}') }).instance.isRepoAdmin(), false)
})

test('isRepoAdmin сообщает об ошибке запроса вместо отказа в правах', async () => {
  await assert.rejects(provider({ [`GET ${API}`]: failure(500) }).instance.isRepoAdmin())
  await assert.rejects(provider({ [`GET ${API}`]: new Error('boom') }).instance.isRepoAdmin())
})

test('U137: listCommitDates отдаёт максимальную дату коммиттера, листая страницы', async () => {
  const { instance } = provider({
    [`GET ${API}/pulls/42/commits?page=1&limit=50`]: list(fixture('commits-page1.json'), 3),
    [`GET ${API}/pulls/42/commits?page=2&limit=50`]: list(fixture('commits-page2.json'), 3),
  })
  assert.equal(await instance.listCommitDates(42), '2026-10-03T10:00:00Z')
})

test('U138: сбой загрузки коммитов деградирует loadPr в пустую дату, не роняя строку дашборда', async () => {
  const { instance } = provider({
    ...READ_ROUTES,
    [USER_KEY]: ok('{"login":"me"}'),
    [`GET ${API}/commits/h2/status`]: ok('{"state":"success","total_count":0,"statuses":[]}'),
    [`GET ${API}/pulls/42/commits?page=1&limit=50`]: failure(500),
  })
  assert.equal((await loadPr(instance, 42, pull({ number: 42 }))).latestCommitAt, '')
})
