import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { install, type InstallContext } from '../src/install/install.mts'
import { doctorRun, fakeRunner, KIT, temp, write } from './doctor-support.mts'
import type { Call } from './doctor-support.mts'
import { update as runUpdate } from './update-support.mts'

// Регрессия на скриншот: агент в исходном репозитории кита получал «submodule не инициализирован»
// и «проект не использует ai-dev-kit» и уходил бродить по путям. Каждое отсутствие кита теперь
// названо и сопровождается командой.

const SOURCE_MARKETPLACE = JSON.stringify({ name: 'ai-dev-kit', plugins: [] })
const INDEX_ENTRY = `160000 ${'0'.repeat(40)} 0\t${KIT}\n`
const silent = (): InstallContext => ({ tty: false, prompt: () => { throw new Error('вопрос без терминала недопустим') } })

describe('diagnosis: чего не хватает в .claude/ai-dev-kit', () => {
  test('update в исходном репозитории кита — блок с git pull', () => {
    const root = temp()
    write(root, '.claude-plugin/marketplace.json', SOURCE_MARKETPLACE)
    const r = runUpdate(root)
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /исходный репозиторий ai-dev-kit/)
    assert.match(r.report().reason, /git pull/)
  })

  test('update: submodule объявлен и не инициализирован (worktree) — команда init', () => {
    const root = temp()
    mkdirSync(join(root, KIT), { recursive: true })
    const r = runUpdate(root, [], { on: line => line.startsWith('git ls-files') ? { stdout: INDEX_ENTRY } : undefined })
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /submodule \.claude\/ai-dev-kit не инициализирован/)
    assert.match(r.report().reason, /git submodule update --init \.claude\/ai-dev-kit/)
  })

  test('update: кит не подключён — обычный блок про отсутствие submodule', () => {
    const r = runUpdate(temp())
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /проект не использует ai-dev-kit/)
  })

  test('doctor в исходном репозитории кита — fix git pull', () => {
    const root = temp()
    write(root, '.claude-plugin/marketplace.json', SOURCE_MARKETPLACE)
    const r = doctorRun(root)
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /исходный репозиторий ai-dev-kit/)
    assert.equal(r.report().fix, 'git pull')
  })

  test('status в исходном репозитории кита — тот же диагноз', () => {
    const root = temp()
    write(root, '.claude-plugin/marketplace.json', SOURCE_MARKETPLACE)
    const calls: Call[] = []
    const result = dispatch(['status'], root, fakeRunner(root, {}, calls))
    assert.equal(result.code, 2)
    assert.equal(JSON.parse(result.stdout).fix, 'git pull')
  })

  test('install в исходном репозитории кита — блок с git pull', () => {
    const root = temp()
    write(root, '.claude-plugin/marketplace.json', SOURCE_MARKETPLACE)
    const result = install({ cwd: root, text: false, agents: 'claude' }, fakeRunner(root), silent())
    assert.equal(result.code, 2)
    assert.match(JSON.parse(result.stdout).reason, /git pull/)
  })
})
