import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as mappers from '../src/mappers.mts'

test('история связывает ответы по родителю, но не по общей позиции', () => {
  const raw = (id: number, reviewId: number, parent: number | null) => ({
    id, user: { login: 'alice' }, body: String(id), created_at: `2026-01-0${id}T00:00:00Z`,
    path: 'src/a.ts', position: 2, commit_id: 'h1', pull_request_review_id: reviewId, in_reply_to_id: parent,
  })
  assert.equal(typeof mappers.toHistoryThreads, 'function')
  const threads = mappers.toHistoryThreads([raw(1, 1, null), raw(2, 2, 1), raw(3, 3, null)])
  assert.deepEqual(threads.map(thread => thread.comments.map(comment => comment.id)), [['1', '2'], ['3']])
})
