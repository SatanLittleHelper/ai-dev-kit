import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { bareProject, fakeRunner, KIT, project, type Call, type Fake } from './doctor-support.mts'

const setup = (root: string, fake: Fake = {}, args: string[] = [], calls: Call[] = []) => {
  const r = dispatch(['setup', ...args], root, fakeRunner(root, fake, calls))
  return { ...r, report: () => JSON.parse(r.stdout) }
}
const pointer = (pinned: string, head: string) => (line: string) => {
  if (line.startsWith('git ls-files --stage')) return { stdout: `160000 ${pinned} 0\t${KIT}\n` }
  if (line.includes('rev-parse HEAD')) return { stdout: `${head}\n` }
}

describe('kit setup: подготовка машины', () => {
  test('агенты берутся из проекта, вопросов нет, итог содержит install и диагностику', () => {
    const root = project()
    const r = setup(root)
    const report = r.report()
    assert.deepEqual(report.agents, ['claude', 'codex', 'opencode'])
    assert.equal(report.agentsFrom, 'files')
    assert.ok(report.install.steps.length > 0)
    assert.ok(Array.isArray(report.diagnostics))
    assert.ok(report.limits.some((line: string) => line.includes('/hooks')), 'ограничение Codex названо')
  })

  test('submodule не на закреплённом коммите — предупреждение с командой', () => {
    const r = setup(project(), { on: pointer('a'.repeat(40), 'b'.repeat(40)) })
    assert.ok(r.report().limits.some((line: string) => line.includes(`git submodule update --init ${KIT}`)), r.stdout)
  })

  test('submodule на закреплённом коммите — предупреждения нет', () => {
    const r = setup(project(), { on: pointer('a'.repeat(40), 'a'.repeat(40)) })
    assert.ok(!r.report().limits.some((line: string) => line.includes('submodule update')), r.stdout)
  })

  test('submodule не инициализирован — код 2 с командой, ничего не запускается', () => {
    const root = bareProject()
    rmSync(join(root, KIT), { recursive: true })
    const calls: Call[] = []
    const r = setup(root, { on: pointer('a'.repeat(40), '') }, [], calls)
    assert.equal(r.code, 2)
    assert.match(r.stderr, /git submodule update --init/)
    assert.equal(calls.some(call => call.line.startsWith('bash ')), false)
  })

  test('--text называет агентов и перезапуск', () => {
    const r = setup(project(), {}, ['--text'])
    assert.match(r.stdout, /агенты: claude, codex, opencode/)
    assert.match(r.stdout, /перезапустите: claude, codex/)
  })
})
