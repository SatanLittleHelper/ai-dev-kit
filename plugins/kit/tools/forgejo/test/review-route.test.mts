import { test } from 'node:test'
import assert from 'node:assert/strict'
import { comment, pull, review, thread } from './helpers.mts'
import { config, harness } from './session-harness.mts'

const routeAction = async (h: ReturnType<typeof harness>): Promise<string> => {
  assert.equal(await h.exec('pr', 'route', '42'), 0)
  return (h.json() as { action: string }).action
}

test('U5: при выключенном флаге чужой PR маршрутизируется как раньше', async () => {
  assert.equal(await routeAction(harness()), 'open-review')
  assert.equal(await routeAction(harness({ files: { '.claude/dev-conventions.json': JSON.stringify({ features: { forgejoPrReview: false } }) } })), 'open-review')
})

test('U6: при включённом флаге чужой PR на ревью получает review-session', async () => {
  assert.equal(await routeAction(harness({ files: config() })), 'review-session')
  const recheck = harness({ files: config(), data: { reviews: { 42: [review({ author: 'me', state: 'changes', commitSha: 'h1' })] } } })
  assert.equal(await routeAction(recheck), 'review-session')
})

test('U7: свои PR и сценарии без ревью не затронуты флагом', async () => {
  const own = harness({
    files: config(),
    data: { pulls: [pull({ number: 42, author: 'me' })], threads: { 42: { threads: [thread({ comments: [comment({ author: 'alice' })] })], general: [] } } },
  })
  assert.equal(await routeAction(own), 'triage')
  const waiting = harness({
    files: config(),
    data: { reviews: { 42: [review({ author: 'me', state: 'changes', commitSha: 'h2' })] }, threads: { 42: { threads: [thread({ comments: [comment({ author: 'me' })] })], general: [] } } },
  })
  assert.equal(await routeAction(waiting), 'overview')
  const ready = harness({ files: config(), data: { reviews: { 42: [review({ author: 'me', state: 'approved', commitSha: 'h2' })] } } })
  assert.equal(await routeAction(ready), 'merge')
})

test('U8: pr session при выключенном флаге завершается кодом 2 без обращений к сети', async () => {
  const h = harness()
  assert.equal(await h.exec('pr', 'session', 'prepare', '42'), 2)
  assert.match(h.err.join('\n'), /фича выключена: features\.forgejoPrReview/)
  assert.equal(h.calls.http.length, 0)
  assert.equal(h.calls.git.length, 0)
})
