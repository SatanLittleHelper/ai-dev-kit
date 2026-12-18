import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { chosen, project, read, SUB, update } from './update-support.mts'
import { install, type InstallContext } from '../src/install/install.mts'
import { fakeRunner, project as installProject, write as put } from './doctor-support.mts'

const PKG = JSON.stringify({ devDependencies: { typescript: '5', eslint: '9', 'typescript-eslint': '8' } })
const KIT_TS = `${SUB}/configs/lint/typescript.mjs`

const silent = (): InstallContext => ({ tty: false, prompt: () => { throw new Error('вопрос без терминала') } })

describe('kit update: шаг lint-configs', () => {
  test('создаёт конфиг в проекте с typescript и идёт после dev-conventions', () => {
    const root = project({ ...chosen('opencode'), 'package.json': PKG, [KIT_TS]: 'export const typescript = () => []\n' })
    const r = update(root)
    const ids = r.report().steps.map((s: { id: string }) => s.id)
    assert.ok(ids.indexOf('lint-configs') === ids.indexOf('dev-conventions') + 1)
    assert.equal(r.step('lint-configs').status, 'ok')
    assert.match(r.step('lint-configs').output, /created: eslint\.config\.mjs/)
    assert.match(read(root, 'eslint.config.mjs'), /kitTypescript\(kitRoot\)/)
  })

  test('повторное обновление ничего не меняет', () => {
    const root = project({ ...chosen('opencode'), 'package.json': PKG, [KIT_TS]: 'export const typescript = () => []\n' })
    update(root)
    const before = read(root, 'eslint.config.mjs')
    const second = update(root)
    assert.match(second.step('lint-configs').output, /unchanged: eslint\.config\.mjs/)
    assert.equal(read(root, 'eslint.config.mjs'), before)
  })

  test('без typescript или без configs в ките шаг пропущен с причиной', () => {
    const noTs = update(project({ ...chosen('opencode'), 'package.json': '{}', [KIT_TS]: 'x' }))
    assert.equal(noTs.step('lint-configs').status, 'skipped')
    assert.match(noTs.step('lint-configs').reason, /typescript/)
    const noKit = update(project({ ...chosen('opencode'), 'package.json': PKG }))
    assert.equal(noKit.step('lint-configs').status, 'skipped')
  })

  test('manual и недостающие зависимости попадают в warnings шага', () => {
    const root = project({
      ...chosen('opencode'), 'package.json': JSON.stringify({ devDependencies: { typescript: '5' } }),
      [KIT_TS]: 'x', 'eslint.config.cjs': 'module.exports = [];\n',
    })
    const warnings: string[] = update(root).step('lint-configs').warnings
    assert.ok(warnings.some(line => line.startsWith('eslint.config.cjs:')))
    assert.ok(warnings.some(line => line.includes('npm install -D eslint@10 typescript-eslint')))
  })
})

describe('kit install: шаг lint-configs', () => {
  test('создаёт конфиг после эффектов и до apply', () => {
    const root = installProject()
    put(root, 'package.json', JSON.stringify({ devDependencies: { typescript: '5' } }))
    put(root, '.claude/ai-dev-kit/configs/lint/typescript.mjs', 'export const typescript = () => []\n')
    const result = install({ cwd: root, text: false, agents: 'claude' }, fakeRunner(root, {}, []), silent())
    const report = JSON.parse(result.stdout)
    const ids = report.steps.map((s: { id: string }) => s.id)
    assert.equal(ids.indexOf('lint-configs'), ids.indexOf('apply') - 1)
    const step = report.steps.find((s: { id: string }) => s.id === 'lint-configs')
    assert.equal(step.status, 'ok')
    assert.ok(step.notes.some((line: string) => line.includes('npm install -D eslint@10 typescript-eslint')))
    assert.equal(existsSync(join(root, 'eslint.config.mjs')), true)
  })

  test('без typescript шаг пропущен', () => {
    const root = installProject()
    const report = JSON.parse(install({ cwd: root, text: false, agents: 'claude' }, fakeRunner(root, {}, []), silent()).stdout)
    assert.equal(report.steps.find((s: { id: string }) => s.id === 'lint-configs').status, 'skipped')
  })

  test('при фатальном сбое эффекта шаг пропущен вместе с apply', () => {
    const root = installProject()
    const runner = fakeRunner(root, { on: line => line.includes('dependencies/install.sh') ? { code: 1, stderr: 'boom' } : undefined }, [])
    const report = JSON.parse(install({ cwd: root, text: false, agents: 'claude' }, runner, silent()).stdout)
    assert.equal(report.steps.find((s: { id: string }) => s.id === 'lint-configs').status, 'skipped')
  })
})
