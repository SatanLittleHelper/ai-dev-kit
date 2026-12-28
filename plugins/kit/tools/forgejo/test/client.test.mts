import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createForgejo } from '../src/provider.mts'
import { API, TOKEN, failure, fixture, list, ok, provider } from './helpers.mts'

const REVIEW = (id: number) => ({ id, user: { login: 'alice' }, state: 'COMMENT', body: '', commit_id: 'c', submitted_at: '2026-10-01T10:00:00Z' })

test('история сохраняет страницу ревью при ошибке следующей', async () => {
  const { instance } = provider({
    [`GET ${API}/pulls/42/reviews?page=1&limit=50`]: list(JSON.stringify(Array.from({ length: 50 }, (_, i) => REVIEW(i + 1))), 51),
    [`GET ${API}/pulls/42/reviews?page=2&limit=50`]: failure(500, 'ошибка'),
    ...Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`GET ${API}/pulls/42/reviews/${i + 1}/comments`, ok('[]')])),
    [`GET ${API}/issues/42/comments?page=1&limit=50`]: list('[]', 0),
  })
  const history = await instance.listReviewHistory(42)
  assert.equal(history.status, 'partial')
  assert.equal(history.reviews.length, 50)
  assert.ok(history.errors.length > 0)
})

test('U6: запрос идёт на /api/v1 хоста с токеном в заголовке', async () => {
  const { instance, calls } = provider({ [`GET ${API}/pulls/42`]: ok(fixture('pull.json')) })
  await instance.getPull(42)
  assert.equal(calls[0].url, 'https://git.example.org/api/v1/repos/team/app/pulls/42')
  assert.equal(calls[0].init?.headers?.Authorization, `token ${TOKEN}`)
  assert.equal(calls[0].init?.headers?.Accept, 'application/json')
})

test('U7: ответ с HTTP-ошибкой превращается в ошибку со статусом', async () => {
  const { instance } = provider({ [`GET ${API}/pulls/42`]: failure(404, 'x'.repeat(600)) })
  await assert.rejects(instance.getPull(42), (error: Error & { status?: number }) => {
    assert.match(error.message, /GET \/repos\/team\/app\/pulls\/42: HTTP 404/)
    assert.ok(!error.message.includes('x'.repeat(501)))
    assert.equal(error.status, 404)
    return true
  })
})

test('U8: сетевой сбой — ошибка без статуса', async () => {
  const { instance } = provider({ [`GET ${API}/pulls/42`]: new Error('boom') })
  await assert.rejects(instance.getPull(42), (error: Error & { status?: number }) => {
    assert.match(error.message, /сеть/)
    assert.equal(error.status, undefined)
    return true
  })
})

test('U9: читает все страницы списка по x-total-count', async () => {
  const { instance, calls } = provider({
    [`GET ${API}/pulls/42/reviews?page=1&limit=50`]: list(JSON.stringify([REVIEW(1), REVIEW(2)]), 3),
    [`GET ${API}/pulls/42/reviews?page=2&limit=50`]: list(JSON.stringify([REVIEW(3)]), 3),
  })
  assert.equal((await instance.listReviews(42)).length, 3)
  assert.equal(calls.length, 2)
})

test('U10: останавливается на пустой странице, если заголовка нет', async () => {
  const { instance, calls } = provider({
    [`GET ${API}/pulls/42/reviews?page=1&limit=50`]: ok(JSON.stringify([REVIEW(1)])),
    [`GET ${API}/pulls/42/reviews?page=2&limit=50`]: ok('[]'),
  })
  assert.equal((await instance.listReviews(42)).length, 1)
  assert.equal(calls.length, 2)
})

test('U11: запрос без ответа дольше таймаута завершается ошибкой', async () => {
  const instance = createForgejo({
    repo: { host: 'git.example.org', owner: 'team', repo: 'app' }, token: TOKEN, http: () => new Promise(() => {}), sleep: async () => {}, timeoutMs: 30_000,
  })
  await assert.rejects(instance.getPull(42), /нет ответа за 30 с/)
})

test('U12: токен не попадает в сообщения ошибок', async () => {
  const server = provider({ [`GET ${API}/pulls/42`]: failure(500, 'echo SECRET') }, 'SECRET')
  await assert.rejects(server.instance.getPull(42), (error: Error) => !error.message.includes('SECRET'))
  const network = provider({ [`GET ${API}/pulls/42`]: new Error('connect failed with token SECRET') }, 'SECRET')
  await assert.rejects(network.instance.getPull(42), (error: Error) => !error.message.includes('SECRET'))
})

test("пустые доступные источники дают полную историю", async () => {
  const { instance } = provider({
    [`GET ${API}/pulls/42/reviews?page=1&limit=50`]: list("[]", 0),
    [`GET ${API}/issues/42/comments?page=1&limit=50`]: list("[]", 0),
  })
  const history = await instance.listReviewHistory(42)
  assert.equal(history.status, "complete")
  assert.deepEqual(history.errors, [])
})

test("отказ всех источников означает недоступную историю и скрывает токен", async () => {
  const { instance } = provider({
    [`GET ${API}/pulls/42/reviews?page=1&limit=50`]: failure(500, TOKEN),
    [`GET ${API}/issues/42/comments?page=1&limit=50`]: failure(500, TOKEN),
  })
  const history = await instance.listReviewHistory(42)
  assert.equal(history.status, "unavailable")
  assert.ok(history.errors.length === 2)
  assert.ok(!history.errors.join(" ").includes(TOKEN))
})

test('история читает комментарии ревью одним запросом: endpoint не постраничный', async () => {
  const comment = { id: 1, user: { login: 'alice' }, body: 'Тут null', path: 'src/a.ts', position: 1, original_position: 0, commit_id: 'c', created_at: '2026-10-01T10:00:00Z' }
  const { instance, calls } = provider({
    [`GET ${API}/pulls/42/reviews?page=1&limit=50`]: list(JSON.stringify([REVIEW(1)]), 1),
    [`GET ${API}/pulls/42/reviews/1/comments`]: ok(JSON.stringify([comment])),
    [`GET ${API}/issues/42/comments?page=1&limit=50`]: list('[]', 0),
  })
  const history = await instance.listReviewHistory(42)
  assert.equal(history.status, 'complete')
  assert.equal(history.threads.length, 1)
  assert.equal(calls.filter(c => c.url.includes('/reviews/1/comments')).length, 1)
})

test('история переживает ошибку чтения комментариев одного ревью и скрывает токен', async () => {
  const { instance } = provider({
    [`GET ${API}/pulls/42/reviews?page=1&limit=50`]: list(JSON.stringify([REVIEW(1)]), 1),
    [`GET ${API}/pulls/42/reviews/1/comments`]: failure(500, TOKEN),
    [`GET ${API}/issues/42/comments?page=1&limit=50`]: list('[]', 0),
  })
  const history = await instance.listReviewHistory(42)
  assert.equal(history.status, 'partial')
  assert.equal(history.errors.length, 1)
  assert.match(history.errors[0], /reviews\/1\/comments: HTTP 500/)
  assert.ok(!history.errors[0].includes(TOKEN))
})

test('история связывает ответы по ревью, файлу и строке без in_reply_to_id', async () => {
  const comment = (id: number, line: number) => ({ id, user: { login: 'alice' }, body: String(id), path: 'src/a.ts', position: line, commit_id: 'c', pull_request_review_id: 1, created_at: `2026-10-0${id}T00:00:00Z` })
  const { instance } = provider({
    [`GET ${API}/pulls/42/reviews?page=1&limit=50`]: list(JSON.stringify([REVIEW(1)]), 1),
    [`GET ${API}/pulls/42/reviews/1/comments`]: ok(JSON.stringify([comment(1, 2), comment(2, 2), comment(3, 7)])),
    [`GET ${API}/issues/42/comments?page=1&limit=50`]: list('[]', 0),
  })
  const history = await instance.listReviewHistory(42)
  assert.equal(history.status, 'complete')
  assert.deepEqual(history.threads.map(thread => thread.comments.map(item => item.id)), [['1', '2'], ['3']])
})

test('история не склеивает замечания к разным удалённым строкам', async () => {
  const comment = (id: number, original: number) => ({ id, user: { login: 'alice' }, body: String(id), path: 'src/a.ts', position: 0, original_position: original, commit_id: 'c', pull_request_review_id: 1, created_at: `2026-10-0${id}T00:00:00Z` })
  const { instance } = provider({
    [`GET ${API}/pulls/42/reviews?page=1&limit=50`]: list(JSON.stringify([REVIEW(1)]), 1),
    [`GET ${API}/pulls/42/reviews/1/comments`]: ok(JSON.stringify([comment(1, 4), comment(2, 9)])),
    [`GET ${API}/issues/42/comments?page=1&limit=50`]: list('[]', 0),
  })
  const history = await instance.listReviewHistory(42)
  assert.deepEqual(history.threads.map(thread => thread.comments.map(item => item.id)), [['1'], ['2']])
})

test('CI: статусы с target_url, джобы по номеру run, шаги и лог шага', async () => {
  const { instance } = provider({
    [`GET ${API}/commits/abc/status`]: ok(JSON.stringify({ state: 'failure', total_count: 2, statuses: [
      { status: 'success', context: 'a', target_url: '/team/app/actions/runs/7/jobs/0' },
      { status: 'failure', context: 'b', target_url: '/team/app/actions/runs/7/jobs/1' },
    ] })),
    [`GET ${API}/actions/runs?run_number=7`]: ok('{"workflow_runs":[{"id":70,"index_in_repo":7}]}'),
    [`GET ${API}/actions/runs/70/jobs`]: ok('[{"id":81,"name":"check"}]'),
    [`GET ${API}/actions/runs?run_number=8`]: ok('{"workflow_runs":[]}'),
    [`GET ${API}/actions/jobs/81`]: ok('{"id":81,"steps":[{"number":9,"name":"Test","status":"failure"}]}'),
    [`GET ${API}/actions/jobs/81/logs?step=9`]: ok('строка лога'),
  })
  assert.deepEqual(await instance.getCiChecks('abc'), { state: 'failure', checks: [{ name: 'b', url: '/team/app/actions/runs/7/jobs/1' }] })
  assert.deepEqual(await instance.listRunJobs(7), [{ id: 81, name: 'check' }])
  assert.deepEqual(await instance.listRunJobs(8), [])
  assert.deepEqual(await instance.listJobSteps(81), [{ number: 9, name: 'Test', status: 'failure' }])
  assert.equal(await instance.getStepLog(81, 9), 'строка лога')
})
