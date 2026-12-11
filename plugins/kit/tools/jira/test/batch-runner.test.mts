import assert from 'node:assert/strict'
import { test } from 'node:test'
import { batchFixture, readBatch } from './batch-support.mts'
import { processBatch, reconcileBatch } from '../src/batch/runner.mts'

test('U1: состояние submitting сохраняется до Jira-вызова', async () => {
  const h = batchFixture(['A1'])
  await processBatch(h.path, h.request(), h.deps({ create: async (_item, _snapshot, onCreated) => {
    assert.equal(readBatch(h.path).items[0]?.status, 'submitting')
    await onCreated({ key: 'ACD-101', url: 'https://jira/browse/ACD-101' })
    return { kind: 'created', key: 'ACD-101', url: 'https://jira/browse/ACD-101' }
  } }))
  assert.equal(readBatch(h.path).items[0]?.key, 'ACD-101')
})

test('U2: оставшийся submitting становится unknown и не отправляется повторно', async () => {
  const h = batchFixture(['A1', 'A2'], { A1: { status: 'submitting' } })
  let sends = 0
  const result = await processBatch(h.path, h.request(), h.deps({ create: async () => { sends += 1; return { kind: 'created', key: 'ACD-102', url: 'u' } } }))
  assert.equal(readBatch(h.path).items[0]?.status, 'unknown')
  assert.equal(readBatch(h.path).items[1]?.status, 'queued')
  assert.equal(sends, 0)
  assert.equal(result.stoppedAt, 'A1')
})

test('U3: отказ A2 останавливает очередь и сохраняет ключ, причину и остаток', async () => {
  const h = batchFixture(['A1', 'A2', 'A3', 'A4'])
  const sent: string[] = []
  const result = await processBatch(h.path, h.request(), h.deps({ create: async (item, _snapshot, onCreated) => {
    sent.push(item.step)
    if (item.step === 'A1') {
      await onCreated({ key: 'ACD-101', url: 'https://jira/browse/ACD-101' })
      return { kind: 'created', key: 'ACD-101', url: 'https://jira/browse/ACD-101' }
    }
    return { kind: 'confirmed-absent', reason: 'тип не разрешён' }
  } }))
  assert.deepEqual(sent, ['A1', 'A2'])
  assert.equal(readBatch(h.path).items[0]?.key, 'ACD-101')
  assert.deepEqual(readBatch(h.path).items.slice(2).map(item => item.status), ['queued', 'queued'])
  assert.deepEqual(result.report, [{ step: 'A1', key: 'ACD-101', url: 'https://jira/browse/ACD-101' }, { step: 'A2', reason: 'тип не разрешён' }, { queued: ['A3', 'A4'] }])
})

test('U4: изменённый пакет нельзя возобновить со старым fingerprint', async () => {
  const h = batchFixture(['A2'], { A2: { status: 'confirmed-absent' } })
  const result = await processBatch(h.path, { manifest: h.updatedManifest(), confirm: h.oldFingerprint }, h.deps())
  assert.equal(result.result, 'needs-confirmation')
  assert.equal(h.calls.create, 0)

  const race = batchFixture(['A1'], { A1: { status: 'unknown', reason: 'обрыв после POST' } })
  let conflict = true
  const deps = race.deps({
    verifyParent: async () => 'match',
    writeTicket: async (_root, _roadmap, _step, key) => {
      if (conflict) { conflict = false; throw new Error(`Ключ ${key} уже назначен другому шагу роадмапа.`) }
    },
  })
  const rejected = await reconcileBatch(race.path, 'A1', { kind: 'key', key: 'ACD-101', url: 'u/ACD-101' }, deps)
  assert.equal(rejected.result, 'stopped')
  const corrected = await reconcileBatch(race.path, 'A1', { kind: 'key', key: 'ACD-102', url: 'u/ACD-102' }, deps)
  assert.equal(corrected.result, 'completed')
  assert.equal(readBatch(race.path).items[0]?.key, 'ACD-102')
  assert.deepEqual(readBatch(race.path).items[0]?.rejectedKeys, ['ACD-101'])
})

test('U5: reconcile --key записывает ключ шага и не запускает остальную очередь', async () => {
  const h = batchFixture(['A1', 'A2'], { A1: { status: 'unknown', reason: 'обрыв после POST' } })
  const result = await reconcileBatch(h.path, 'A1', { kind: 'key', key: 'ACD-101', url: 'u/ACD-101' }, h.deps())
  assert.equal(h.calls.create, 0)
  assert.equal(h.calls.inspect, 0)
  assert.equal(h.calls.write, 1)
  assert.deepEqual(result.report, [{ step: 'A1', key: 'ACD-101', url: 'u/ACD-101' }, { queued: ['A2'] }])
  assert.equal(readBatch(h.path).items[1]?.status, 'queued')
})

test('U6: reconcile --key с несовпавшим родителем останавливается без записи в роадмап', async () => {
  const h = batchFixture(['A1'], { A1: { status: 'unknown', reason: 'обрыв после POST' } })
  const result = await reconcileBatch(h.path, 'A1', { kind: 'key', key: 'ACD-101', url: 'u/ACD-101' }, h.deps({ verifyParent: async () => 'mismatch' }))
  assert.equal(result.result, 'stopped')
  assert.equal(h.calls.write, 0)
})
