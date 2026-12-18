import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { batchFixture, readBatch } from '../../jira/test/batch-support.mts'
import { processBatch } from '../../jira/src/batch/runner.mts'
import { parseRoadmap } from '../src/parse.mts'
import { read, roadmapMd, stateJson, stepLine, stepState, tempDir, write } from './support.mts'
import { setStepTicket } from '../src/ticket.mts'

test('U5: ключ назначается одному шагу и сохраняет его идентичность', () => {
  const root = tempDir()
  write(root, 'docs/rm/2026-01-01-rm-roadmap.md', roadmapMd(stepLine('A1', { jira: 'TBD' }), stepLine('A2', { jira: 'TBD' })))
  const original = stateJson([stepState('A1'), stepState('A2', { title: 'Второй' })], 'rm').replaceAll('\"dependsOn\": []', '\"dependsOn\": [ ]').replaceAll('\n', '\r\n')
  write(root, 'docs/rm/roadmap-state.json', original)
  assert.equal(setStepTicket(root, 'A1', { roadmap: 'rm', key: 'ACD-101' }).result, 'ok')
  assert.match(read(root, 'docs/rm/2026-01-01-rm-roadmap.md'), /A1[^\n]*ACD-101/)
  assert.equal(read(root, 'docs/rm/roadmap-state.json'), original.replace('\"ticket\": \"TBD\"', '\"ticket\": \"ACD-101\"'))
  const state = JSON.parse(read(root, 'docs/rm/roadmap-state.json'))
  assert.deepEqual(state.steps, [stepState('A1', { ticket: 'ACD-101' }), stepState('A2', { title: 'Второй' })])
  assert.deepEqual(parseRoadmap(read(root, 'docs/rm/2026-01-01-rm-roadmap.md')).steps.map(step => step.ticket), ['ACD-101', 'TBD'])
  assert.equal(setStepTicket(root, 'A2', { roadmap: 'rm', key: 'ACD-101' }).result, 'blocked')
  assert.deepEqual(JSON.parse(read(root, 'docs/rm/roadmap-state.json')).steps.map((step: { ticket: string }) => step.ticket), ['ACD-101', 'TBD'])
})

test('U6: изменение одного файла во время записи не оставляет рассинхронизацию', () => {
  const root = tempDir()
  const md = 'docs/rm/2026-01-01-rm-roadmap.md'
  write(root, md, roadmapMd(stepLine('A1', { jira: 'TBD' })))
  write(root, 'docs/rm/roadmap-state.json', stateJson([stepState('A1')], 'rm'))
  const result = setStepTicket(root, 'A1', { roadmap: 'rm', key: 'ACD-101' }, { beforeWrite: file => {
    if (file.endsWith('2026-01-01-rm-roadmap.md')) write(root, md, `${read(root, md)}\nчужая правка`)
  } })
  assert.equal(result.result, 'blocked')
  assert.match(read(root, md), /чужая правка/)
  assert.equal(parseRoadmap(read(root, md)).steps[0]?.ticket, 'TBD')
  assert.equal(JSON.parse(read(root, 'docs/rm/roadmap-state.json')).steps[0].ticket, 'TBD')
})

test('U7: возобновление после ошибки записи применяет сохранённый ключ без Jira POST', async () => {
  const h = batchFixture(['A1'], { A1: { status: 'created', key: 'ACD-101', url: 'https://jira/browse/ACD-101', parentCheck: 'match', roadmapWritten: false } })
  const root = h.createRoadmap()
  // Имитируем гибель writer между записями Markdown и JSON, включая его process lock.
  const source = `import { setStepTicket } from ${JSON.stringify(new URL('../src/ticket.mts', import.meta.url).href)}
    setStepTicket(process.argv[1], 'A1', { roadmap: 'rm', key: 'ACD-101' }, { beforeWrite(path) {
      if (path.endsWith('.json')) process.exit(23)
    } })`
  const interrupted = spawnSync(process.execPath, ['--input-type=module', '-e', source, root])
  assert.equal(interrupted.status, 23, interrupted.stderr.toString())
  assert.equal(parseRoadmap(read(root, 'docs/rm/2026-01-01-rm-roadmap.md')).steps[0].ticket, 'ACD-101')
  assert.equal(h.roadmapTicket('A1'), 'TBD')
  assert.equal(readBatch(h.path).items[0]?.key, 'ACD-101')
  assert.equal(readBatch(h.path).items[0]?.roadmapWritten, false)
  await processBatch(h.path, h.request(), h.deps({ projectRoot: root, writeTicket: h.realRoadmapWriter(root) }))
  assert.equal(h.calls.create, 0)
  assert.equal(h.roadmapTicket('A1'), 'ACD-101')
  assert.equal(readBatch(h.path).items[0]?.roadmapWritten, true)
})
