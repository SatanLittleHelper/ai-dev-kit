import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pullRows } from '../src/status.mts'
import { fakeProvider } from './fake.mts'
import { comment, pull, review, thread } from './helpers.mts'

const NOW = Date.parse('2026-10-10T12:00:00Z')
const idle = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString()
const order = async (data: Parameters<typeof fakeProvider>[0], required = 1) => (await pullRows(fakeProvider(data), NOW, required)).rows.map(row => row.number)

test('U44: требующие действия — мои раньше чужих: слить, затем остальные свои, затем чужие', async () => {
  assert.deepEqual(await order({
    me: 'me',
    pulls: [
      pull({ number: 1, author: 'me', updatedAt: idle(30) }),
      pull({ number: 2, updatedAt: idle(1) }),
      pull({ number: 3, author: 'me', updatedAt: idle(1) }),
    ],
    reviews: { 3: [review({ author: 'dave' })] },
    threads: { 1: { threads: [thread({ comments: [comment()] })], general: [] } },
  }), [3, 1, 2])
})

test('U121: мой PR выше чужих, среди чужих выше тот, где дольше тишина', async () => {
  assert.deepEqual(await order({
    me: 'me',
    pulls: [
      pull({ number: 1, updatedAt: idle(1) }),
      pull({ number: 2, updatedAt: idle(20) }),
      pull({ number: 3, author: 'me', conflicted: true, updatedAt: idle(10) }),
    ],
    reviews: { 3: [review({ author: 'dave' })] },
  }), [3, 2, 1])
})

test('U122: чужой PR открывается моим апрувом, только если после него не ждать никого ещё', async () => {
  const pulls = [
    pull({ number: 1, headSha: 'red', updatedAt: idle(40) }),
    pull({ number: 2, updatedAt: idle(30) }),
    pull({ number: 3, updatedAt: idle(20) }),
    pull({ number: 4, updatedAt: idle(10) }),
    pull({ number: 5, updatedAt: idle(1) }),
  ]
  const approved = review({ author: 'dave' })
  assert.deepEqual(await order({
    me: 'me', pulls,
    ci: { red: { state: 'failure', failed: ['build'] } },
    reviews: { 1: [approved], 2: [], 3: [approved, review({ id: 'x', author: 'carol', state: 'changes' })], 4: [approved], 5: [approved] },
    threads: { 4: { threads: [thread({ comments: [comment({ author: 'carol' })] })], general: [] } },
  }, 2), [5, 1, 2, 3, 4])
})

test('U123: свой конфликт выше чужих и без двух дней тишины, но не выше слияния', async () => {
  assert.deepEqual(await order({
    me: 'me',
    pulls: [
      pull({ number: 1, updatedAt: idle(1) }),
      pull({ number: 2, author: 'me', conflicted: true, updatedAt: idle(48) }),
      pull({ number: 3, author: 'me', conflicted: true, updatedAt: idle(47) }),
      pull({ number: 4, author: 'me', updatedAt: idle(0) }),
    ],
    reviews: { 4: [review({ author: 'dave' })] },
  }), [4, 2, 3, 1])
})

test('U124: «ждёт других» — сначала мои, затем по времени тишины', async () => {
  assert.deepEqual(await order({
    me: 'me',
    pulls: [
      pull({ number: 1, updatedAt: idle(1) }),
      pull({ number: 2, author: 'me', updatedAt: idle(5) }),
      pull({ number: 3, updatedAt: idle(90) }),
    ],
    reviews: { 1: [review()], 3: [review({ state: 'changes' })] },
  }), [2, 3, 1])
})

test('U125: стек получает лучший ярус и самую долгую тишину своих PR в группе', async () => {
  assert.deepEqual(await order({
    me: 'me',
    pulls: [
      pull({ number: 1, updatedAt: idle(10) }),
      pull({ number: 2, headRef: 'a', updatedAt: idle(1) }),
      pull({ number: 3, headRef: 'b', baseRef: 'a', updatedAt: idle(20) }),
    ],
  }), [2, 3, 1])
})

test('U45: при 50 открытых PR выставляется признак усечения', async () => {
  const many = (count: number) => fakeProvider({ me: 'me', pulls: Array.from({ length: count }, (_, index) => pull({ number: index + 1 })) })
  assert.equal((await pullRows(many(50))).truncated, true)
  assert.equal((await pullRows(many(49))).truncated, false)
})

test('U62: строка дашборда несёт состояние CI и упавшие проверки; упавший CI на своём PR — в «требует действия»', async () => {
  const failed = { state: 'failure' as const, failed: ['[CI] build and test / check (pull_request)'] }
  const provider = fakeProvider({ me: 'me', pulls: [pull({ number: 1, author: 'me', headSha: 'a' }), pull({ number: 2, author: 'me', headSha: 'b' })], ci: { a: failed, b: { state: 'success', failed: [] } } })
  const { rows } = await pullRows(provider)
  assert.deepEqual(rows.map(row => [row.number, row.scenario, row.ci, row.failedChecks]), [[1, 'ci-failed', 'failure', failed.failed], [2, 'none-own', 'success', []]])
})

test('U64: строка дашборда несёт ссылку на PR и возраст последней активности', async () => {
  const now = Date.parse('2026-10-03T12:00:00Z')
  const provider = fakeProvider({ me: 'me', pulls: [
    pull({ number: 1, url: 'https://git.example.org/team/app/pulls/1', updatedAt: '2026-10-03T11:55:00Z' }),
    pull({ number: 2, updatedAt: '2026-10-03T09:00:00Z' }),
    pull({ number: 3, updatedAt: '2026-10-01T12:00:00Z' }),
    pull({ number: 4, updatedAt: '' }),
  ] })
  const { rows } = await pullRows(provider, now)
  const by = (n: number) => rows.find(row => row.number === n)
  assert.equal(by(1)?.url, 'https://git.example.org/team/app/pulls/1')
  assert.deepEqual([1, 2, 3, 4].map(n => by(n)?.activity), ['5 мин', '3 ч', '2 дн', ''])
})

test('U126: чужие PR с конфликтом — в конце своей группы, как бы давно они ни лежали', async () => {
  const data = {
    me: 'me',
    pulls: [
      pull({ number: 1, conflicted: true, updatedAt: idle(90) }),
      pull({ number: 2, updatedAt: idle(1) }),
      pull({ number: 3, author: 'me', conflicted: true, updatedAt: idle(10) }),
      pull({ number: 4, conflicted: true, updatedAt: idle(80) }),
      pull({ number: 5, updatedAt: idle(1) }),
    ],
    reviews: { 3: [review({ author: 'dave' })], 4: [review({ state: 'changes' })], 5: [review()] },
  }
  assert.deepEqual(await order(data), [3, 2, 1, 5, 4])
})

test('U127: стек уходит в конец, только если чужой конфликт у его корня', async () => {
  assert.deepEqual(await order({
    me: 'me',
    pulls: [
      pull({ number: 1, headRef: 'a', conflicted: true, updatedAt: idle(90) }),
      pull({ number: 2, baseRef: 'a', updatedAt: idle(1) }),
      pull({ number: 3, headRef: 'c', updatedAt: idle(1) }),
      pull({ number: 4, baseRef: 'c', conflicted: true, updatedAt: idle(1) }),
    ],
  }), [3, 4, 1, 2])
})

test('U128: свой PR с упавшим CI — сразу после готовых к слиянию, выше чужих, даже свежий и без апрува', async () => {
  assert.deepEqual(await order({
    me: 'me',
    pulls: [
      pull({ number: 1, updatedAt: idle(90) }),
      pull({ number: 2, updatedAt: idle(20) }),
      pull({ number: 3, author: 'me', headSha: 'red', updatedAt: idle(1) }),
      pull({ number: 4, author: 'me', updatedAt: idle(1) }),
    ],
    ci: { red: { state: 'failure', failed: ['build'] } },
    reviews: { 2: [review({ author: 'dave' })], 4: [review({ author: 'dave' })] },
  }, 1), [4, 3, 1, 2])
})

test('U129: свой PR с конфликтом — в одном ярусе с красным CI, выше своих замечаний; стек с моим PR не уходит в конец', async () => {
  assert.deepEqual(await order({
    me: 'me',
    pulls: [
      pull({ number: 1, author: 'me', updatedAt: idle(90) }),
      pull({ number: 2, author: 'me', conflicted: true, updatedAt: idle(1) }),
      pull({ number: 3, headRef: 'a', conflicted: true, updatedAt: idle(1) }),
      pull({ number: 4, author: 'me', baseRef: 'a', headSha: 'red', updatedAt: idle(1) }),
      pull({ number: 5, updatedAt: idle(90) }),
    ],
    ci: { red: { state: 'failure', failed: ['build'] } },
    threads: { 1: { threads: [thread({ comments: [comment()] })], general: [] } },
  }), [2, 3, 4, 1, 5])
})
