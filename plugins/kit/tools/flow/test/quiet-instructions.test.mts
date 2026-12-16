import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { guard } from '../src/guard.mts'
import { instructionsFor } from '../src/instructions.mts'
import { begin, readStateFile, tempRoot } from './support.mts'

test('B1 U35: инструкции флоу и напоминание guard согласованы с тихим ожиданием', () => {
  for (const agent of ['claude', 'codex']) {
    const text = (['spec', 'test-plan', 'plan'] as const).flatMap(stage => instructionsFor(stage, [], { agent })).join('\n')

    assert.match(text, /одним фоновым вызовом без --timeout/, agent)
    assert.doesNotMatch(text, /при таймауте/i, agent)
    assert.match(text, /явным --timeout/, agent)
    assert.doesNotMatch(text, /повторите flow wait/i, agent)
  }

  const root = tempRoot()
  begin(root, 'F1')
  const state = readStateFile(root, 'F1')
  writeFileSync(join(root, 'tmp', 'flow', 'F1.json'), JSON.stringify({ ...state, session: { stage: 'spec', draft: 'd', target: 't', resultFile: 'r', draftHash: 'h', status: 'open', startedAt: '2026-11-23T00:00:00.000Z' } }))

  const reminder = guard({ root, event: 'stop', branch: 'task-flow-f1', probe: { alive: () => false, started: () => null } })

  assert.equal(reminder.decision, 'deny')
  assert.match(reminder.message ?? '', /одним фоновым вызовом без --timeout/)
  assert.doesNotMatch(reminder.message ?? '', /повторяйте при таймауте/)
})
