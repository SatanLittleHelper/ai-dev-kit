import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { doctor } from '../src/doctor/doctor.mts'
import { doctorRun, fakeRunner, KIT, mkdirSync, project, temp, write } from './doctor-support.mts'

describe('doctor: предусловия', () => {
  test('U4: вне git-репозитория код 2', () => {
    const r = doctorRun(temp(), { on: line => line.startsWith('git ') ? { code: 128 } : undefined })
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /не git-репозиторий/)
    assert.ok(r.calls.every(call => call.line.startsWith('git ')))
  })

  test('U5: нет кита или submodule не инициализирован', () => {
    const root = temp()
    assert.equal(doctorRun(root).code, 2)
    mkdirSync(join(root, KIT), { recursive: true })
    const r = doctorRun(root, { on: line => line.startsWith('git ls-files ')
      ? { stdout: `160000 ${'0'.repeat(40)} 0\t${KIT}\n` } : undefined })
    assert.equal(r.code, 2)
    assert.equal(r.report().fix, `git submodule update --init ${KIT}`)
  })

  test('U6: неверные аргументы и kit.agents', () => {
    const root = project()
    const byArgument = doctorRun(root, {}, ['--agents', 'foo'])
    assert.equal(byArgument.code, 2)
    assert.match(byArgument.report().reason, /foo/)
    const byFlag = doctorRun(root, {}, ['--nope'])
    assert.equal(byFlag.code, 2)
    assert.match(byFlag.stderr, /--nope/)
    write(root, '.claude/dev-conventions.json', JSON.stringify({ kit: { agents: ['foo'] } }))
    const byConfig = doctorRun(root)
    assert.equal(byConfig.code, 2)
    assert.match(byConfig.report().reason, /kit\.agents.*foo/)

    write(root, '.claude/dev-conventions.json', '{')
    const explicit = doctorRun(root, {}, ['--agents', 'codex'])
    assert.equal(explicit.code, 0)
    assert.equal(explicit.report().agentsFrom, 'argument')
    assert.deepEqual(explicit.report().agents, ['codex'])
  })

  test('U7: старая версия Node является ошибкой', () => {
    const root = project()
    const r = doctor({ cwd: root, text: false }, fakeRunner(root), '22.1.0')
    const node = JSON.parse(r.stdout).checks.find((c: { id: string }) => c.id === 'kit:confirmed:node')
    assert.equal(r.code, 1)
    assert.equal(node.status, 'error')
    assert.match(node.message, /24/)
  })
})
