import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { nextPackage } from '../src/next.mts'
import { submitDraft } from '../src/submit.mts'
import { waitForDecision } from '../src/wait.mts'
import { loadTask } from '../src/task-access.mts'
import { docPath, expectBlocked } from './support.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'
import { closeDoc, reachBranches, stateOf } from './parallel-support.mts'

const NOW = new Date(2026, 11, 17)

test('I2: правка спеки во время тест-плана останавливает ветки и требует решения пользователя', () => {
  const { root, id } = reachBranches()
  writeFileSync(docPath(root, 'spec'), 'правка во время тест-плана')

  assert.equal('state' in loadTask({ root, id }), true)
  const state = stateOf(root, id)
  assert.equal(state.drift?.some(entry => entry.stage === 'spec'), true)
  assert.equal(state.parallel?.branches.tests.status, 'stopped')
  assert.match(expectBlocked(nextPackage({ root, id, now: NOW, stage: 'test-plan', agent: 'claude' })).reason, /решение пользователя/)
})

test('I10: решение о согласовании не закрывает стадию при изменившемся основании', () => {
  const { root, id } = reachBranches()
  seedRules(root)
  mkdirSync(`${root}/tmp/drafts`, { recursive: true })
  writeFileSync(`${root}/tmp/drafts/${id}-test-plan.md`, '# тест-план')
  const stub = stubRunners({ result: { decision: 'approved', message: 'ок' }, review: [] })
  submitDraft({ root, cwd: root, id, runners: stub.runners, now: NOW, agent: 'claude' })

  writeFileSync(docPath(root, 'spec'), 'основание изменилось до ответа')
  const response = waitForDecision({ root, id, runners: stub.runners, sleep: () => {}, now: NOW })

  assert.notEqual(response.result, 'ok')
  assert.equal(stateOf(root, id).stages.find(stage => stage.name === 'test-plan')?.status, 'pending')
})
