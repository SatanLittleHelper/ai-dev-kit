import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { recoverPlan } from '../src/recover-plan.mts'
import { readState, writeState } from '../src/store.mts'
import { begin, closeThrough, expectOk, tempRoot } from './support.mts'

test('восстанавливает проверенный план без сброса истории', () => {
  const root = tempRoot(); begin(root, 'C1'); closeThrough(root, 'C1', 'test-plan')
  const draft = join(root, 'tmp', 'drafts', 'c1-plan.md')
  mkdirSync(dirname(draft), { recursive: true })
  const reviewed = '# План\n\n<!-- plan-review:implementation -->\nСодержание\n<!-- plan-review:end -->\n'
  const note = '<!-- plan-review:disagreement -->\n## Не сошлись\n\nЗамечание.\n<!-- plan-review-disagreement:end -->\n'
  writeFileSync(draft, note + reviewed)
  const state = readState(root, 'C1')!
  const hash = createHash('sha256').update(reviewed).digest('hex')
  state.reviews = { plan: { status: 'exhausted', draft, draftHash: hash } }
  writeState(root, state)
  const before = readState(root, 'C1')
  expectOk(recoverPlan({ root, id: 'C1' }))
  assert.equal(readFileSync(join(root, 'tmp', 'flow', 'C1', `reviewed-plan-${hash}.md`), 'utf8'), reviewed)
  assert.deepEqual(readState(root, 'C1'), before)
  assert.equal(readFileSync(draft, 'utf8'), note + reviewed)
})
