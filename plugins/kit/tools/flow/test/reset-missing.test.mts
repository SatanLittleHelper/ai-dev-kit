import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { resetMissing } from '../src/reset-missing.mts'
import { begin, closeThrough, docPath, expectBlocked, expectOk, initTestRepository, readStateFile, tempRoot } from './support.mts'

const now = new Date('2026-12-16T00:00:00Z')

test('подтверждённое удаление сбрасывает согласованные стадии', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'plan')
  const path = docPath(root, 'spec'); rmSync(path)
  expectOk(resetMissing({ root, id: 'A1', stage: 'spec', evidence: path, reason: 'документ удалён', now }))
  const state = readStateFile(root, 'A1')
  const index = state.stages.findIndex(stage => stage.name === 'spec')
  assert.ok(index >= 0 && state.stages.slice(index).every(stage => stage.status === 'pending'))
  assert.ok(state.history?.some(entry => entry.event === 'restart' && entry.stage === 'spec' && entry.reason === 'документ удалён'))
})

test('чужой путь не меняет согласование', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'plan')
  const before = readStateFile(root, 'A1'); rmSync(docPath(root, 'spec'))
  expectBlocked(resetMissing({ root, id: 'A1', stage: 'spec', evidence: docPath(root, 'plan'), reason: 'ошибка', now }))
  assert.deepEqual(readStateFile(root, 'A1'), before)
})

test('без причины или при существующем документе сброс запрещён', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'plan')
  const before = readStateFile(root, 'A1'); const path = docPath(root, 'spec')
  expectBlocked(resetMissing({ root, id: 'A1', stage: 'spec', evidence: path, reason: 'удалён', now }))
  assert.deepEqual(readStateFile(root, 'A1'), before)
  rmSync(path)
  expectBlocked(resetMissing({ root, id: 'A1', stage: 'spec', evidence: path, reason: '', now }))
  assert.deepEqual(readStateFile(root, 'A1'), before)
})

test('CLI подтверждает удаление с указанным путём и причиной', () => {
  const root = tempRoot(); initTestRepository(root)
  const cli = fileURLToPath(new URL('../cli/main.mts', import.meta.url))
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, env: { ...process.env, KIT_ACTIVITY_DIR: join(root, 'activity') }, encoding: 'utf8' })
  assert.equal(run('start', 'A1', '--no-tracker').status, 0)
  mkdirSync(join(root, 'docs')); writeFileSync(join(root, 'docs', 'spec.md'), 'согласовано')
  assert.equal(run('skip', 'spec', '--reason', 'approved: docs/spec.md').status, 0)
  rmSync(join(root, 'docs', 'spec.md'))
  const output = run('reset-missing', 'spec', '--evidence', 'docs/spec.md', '--reason', 'документ удалён')
  assert.equal(output.status, 0, output.stdout)
  assert.equal(JSON.parse(output.stdout).current, 'spec')
})
