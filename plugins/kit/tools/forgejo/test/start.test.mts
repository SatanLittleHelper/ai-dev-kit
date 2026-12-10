import { test } from 'node:test'
import assert from 'node:assert/strict'
import { config, harness, PATCH } from './session-harness.mts'

interface Started {
  patchPath: string
  seenPath: string
  snapshotPath: string
  reviewCommand: string[]
}

test('U153: start чистит stale seen/draft и печатает пути + готовый plannotator-argv с --title и --patch-file', async () => {
  const h = harness({ files: { ...config(), 'tmp/drafts/pr-42.patch': PATCH, 'tmp/drafts/pr-42-seen.json': '[{"stale":true}]', 'tmp/drafts/pr-42-draft.json': '{"stale":true}' } })
  assert.equal(await h.exec('pr', 'session', 'start', '42', '--title', 'PR #42 · скрыто файлов: 2'), 0)
  const result = h.json() as Started
  assert.deepEqual([result.patchPath, result.seenPath, result.snapshotPath], ['tmp/drafts/pr-42.patch', 'tmp/drafts/pr-42-seen.json', 'tmp/drafts/pr-42-draft.json'])
  assert.deepEqual(h.calls.removed, ['tmp/drafts/pr-42-seen.json', 'tmp/drafts/pr-42-draft.json'])
  assert.deepEqual(result.reviewCommand, ['plannotator', 'review', '--patch-file', 'tmp/drafts/pr-42.patch', '--title', 'PR #42 · скрыто файлов: 2', '--gate', '--json'])
})

test('U154: start без подготовленного патча — код 2 и указание на prepare', async () => {
  const h = harness({ files: config() })
  assert.equal(await h.exec('pr', 'session', 'start', '42', '--title', 'PR #42'), 2)
  assert.match(h.err.join('\n'), /pr session prepare 42/)
})

test('U155: start без --title — код 2', async () => {
  const h = harness({ files: { ...config(), 'tmp/drafts/pr-42.patch': PATCH } })
  assert.equal(await h.exec('pr', 'session', 'start', '42'), 2)
})
