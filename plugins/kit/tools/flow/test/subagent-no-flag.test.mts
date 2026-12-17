import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { run } from '../cli/run.mts'
import { FIXTURE, asWith, normalTask, writeConfig } from './subagent-support.mts'
import { initTestRepository, readStateFile } from './support.mts'

const cli = (root: string, ...args: string[]): Record<string, unknown> => {
  let out = ''
  run(args, { cwd: root, out: text => { out += text } })
  return JSON.parse(out)
}

test('E2 U35: --no-subagents возвращает ответ, совпадающий с flow.subagents: false', () => {
  for (const [through, method] of [['spec', undefined], ['test-plan', undefined], ['plan', 'inline']] as const) {
    const root = normalTask(through)
    const options = { ...(method ? { method } : {}) }

    const flagged = asWith(root, 'claude', { ...options, noSubagents: true })
    writeConfig(root, { flow: { subagents: false } })
    const off = asWith(root, 'claude', options)

    assert.deepEqual(flagged, off, through)
    assert.equal(JSON.stringify(flagged).includes('subagentTask'), false, through)
    assert.equal(JSON.stringify(flagged).includes('subagentsUnavailable'), false, through)
  }
})

test('E2 U35: --no-subagents подавляет subagentsUnavailable у неподдерживаемых агентов и при отказе sidecar-implement', () => {
  const root = normalTask('plan')
  const cases = [
    ['codex', undefined, 'inline'],
    ['opencode', undefined, 'inline'],
    ['refused', FIXTURE, 'inline'],
    ['partial', FIXTURE, 'sidecar-implement'],
  ] as const
  for (const [agent, capabilities, method] of cases) {
    const options = { ...(method ? { method } : {}), ...(capabilities ? { capabilities } : {}) }
    const without = asWith(root, agent, options)
    const flagged = asWith(root, agent, { ...options, noSubagents: true })
    const text = JSON.stringify(flagged)

    assert.equal(text.includes('subagentsUnavailable'), false, agent)
    assert.equal(text.includes('subagentTask'), false, agent)
    assert.equal(text.includes('mainAgentInstructions'), false, agent)
    assert.notEqual(JSON.stringify(without), text, `${agent}: без флага ответ должен содержать причину`)
  }
})

test('E2 U36: --no-subagents не меняет состояние и настройки и не действует на следующий вызов', () => {
  const root = normalTask('spec')
  initTestRepository(root)
  writeConfig(root, { documents: {} })
  const config = join(root, '.claude', 'dev-conventions.json')
  const stateBefore = JSON.stringify(readStateFile(root, 'E1'))
  const configBefore = readFileSync(config, 'utf8')

  const flagged = cli(root, 'next', '--task', 'E1', '--agent', 'claude', '--no-subagents')
  assert.equal(flagged.result, 'ok')
  assert.equal(JSON.stringify(flagged).includes('subagentTask'), false)

  assert.equal(JSON.stringify(readStateFile(root, 'E1')), stateBefore)
  assert.equal(readFileSync(config, 'utf8'), configBefore)
  assert.equal(JSON.stringify(cli(root, 'next', '--task', 'E1', '--agent', 'claude')).includes('subagentTask'), true)
})
