import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { install, type InstallContext } from '../src/install/install.mts'
import { bareProject, fakeRunner, project, treeSnapshot } from './doctor-support.mts'
import type { Call } from './doctor-support.mts'

const silent = (): InstallContext => ({
  tty: false,
  prompt: () => {
    throw new Error('без терминала вопрос задавать нельзя')
  },
})

const stepOf = (report: any, id: string) => report.steps.find((step: { id: string }) => step.id === id)

describe('install: ошибки и частичное применение', () => {
  test('U26 фатальный dependencies — код 1, apply не вызван, последующие шаги не начаты', () => {
    const root = project()
    const tree = treeSnapshot(root)
    const calls: Call[] = []
    const result = install(
      { cwd: root, text: false, agents: 'claude,codex,opencode' },
      fakeRunner(root, { on: line => line.includes('dependencies/install.sh') ? { code: 1, stderr: 'deps boom' } : undefined }, calls),
      silent(),
    )
    assert.equal(result.code, 1)
    const report = JSON.parse(result.stdout)
    assert.equal(report.result, 'failed')
    assert.equal(stepOf(report, 'dependencies').status, 'failed')
    assert.match(stepOf(report, 'dependencies').reason, /deps boom/)
    for (const id of ['dev-conventions', 'pre-push', 'apply']) assert.equal(stepOf(report, id).status, 'skipped', id)
    assert.deepEqual(treeSnapshot(root), tree, '.claude/settings.json не перезаписан после сбоя')
  })

  test('U27 падает только best-effort миграция — apply выполнен, управляемые файлы на месте, код 1', () => {
    const root = bareProject()
    const calls: Call[] = []
    const result = install(
      { cwd: root, text: false, agents: 'claude' },
      fakeRunner(root, { on: line => line.includes('migrate-legacy-skills') ? { code: 1, stderr: 'no npx' } : undefined }, calls),
      silent(),
    )
    assert.equal(result.code, 1)
    const report = JSON.parse(result.stdout)
    assert.equal(stepOf(report, 'migrate').status, 'failed')
    for (const id of ['hooks', 'claude-plugins', 'dependencies', 'dev-conventions', 'pre-push', 'apply']) {
      assert.equal(stepOf(report, id).status, 'ok', id)
    }
    assert.ok(existsSync(join(root, '.claude/settings.json')), 'управляемые файлы записаны')
    assert.ok(existsSync(join(root, 'CLAUDE.md')))
    const effect = calls.filter(call => call.line.startsWith('bash '))
    assert.ok(effect.length > 0)
    for (const call of [...effect, calls.find(call => call.line === 'git config submodule.recurse true')!]) {
      assert.notEqual(call.timeout, undefined, `таймаут обязателен: ${call.line}`)
    }
  })

  test('U31 повтор после фатального сбоя сходится к дереву успешного прогона', () => {
    const root = bareProject()
    const broken = install(
      { cwd: root, text: false, agents: 'claude' },
      fakeRunner(root, { on: line => line.includes('dependencies/install.sh') ? { code: 1, stderr: 'boom' } : undefined }),
      silent(),
    )
    assert.equal(broken.code, 1)
    const retry = install({ cwd: root, text: false, agents: 'claude' }, fakeRunner(root), silent())
    assert.equal(retry.code, 0, retry.stdout)
    const reference = bareProject()
    assert.equal(install({ cwd: reference, text: false, agents: 'claude' }, fakeRunner(reference), silent()).code, 0)
    assert.deepEqual(treeSnapshot(root), treeSnapshot(reference))
  })
})
