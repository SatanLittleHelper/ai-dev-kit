import { join } from 'node:path'
import { AGENT_CAPABILITIES } from '../src/agent-capabilities.mts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { initTestRepository } from './support.mts'
import { normalTask } from './subagent-support.mts'

const CLI = fileURLToPath(new URL('../cli/main.mts', import.meta.url))

// Ключи пакета стадии plan до появления делегирования.
const LEGACY_KEYS = ['draftPath', 'instructions', 'language', 'rules', 'rulesDir', 'stacks', 'stage', 'targetPath', 'testPlan']

function next(cwd: string, agent: string): { code: number; json: { stage: string; package: Record<string, unknown> } } {
  const run = spawnSync(process.execPath, [CLI, 'next', '--task', 'E1', '--agent', agent], { cwd, env: { ...process.env, KIT_ACTIVITY_DIR: join(cwd, 'activity') }, encoding: 'utf8' })
  return { code: run.status ?? -1, json: JSON.parse(run.stdout) }
}

test('I1: flow next --agent claude отдаёт subagentTask через CLI', () => {
  const root = normalTask('test-plan')
  initTestRepository(root)

  const { code, json } = next(root, 'claude')

  assert.equal(code, 0)
  assert.equal(json.stage, 'plan')
  assert.equal(typeof json.package.subagentTask, 'string')
  assert.ok(Array.isArray(json.package.mainAgentInstructions))
})

test('I2: flow next --agent codex через CLI: делегирование либо прежний пакет с причиной', () => {
  const root = normalTask('test-plan')
  initTestRepository(root)

  const { code, json } = next(root, 'codex')

  assert.equal(code, 0)
  if (AGENT_CAPABILITIES.codex.supported) assert.equal(typeof json.package.subagentTask, 'string')
  else assert.deepEqual(Object.keys(json.package).sort(), [...LEGACY_KEYS, 'subagentsUnavailable'].sort())
})
