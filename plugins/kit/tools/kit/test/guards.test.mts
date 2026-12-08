import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkGuards } from '../src/checks/guards.mts'
import { validate } from '../src/validate.mts'

const repo = fileURLToPath(new URL('../../../../..', import.meta.url))
const entries = [
  { id: 'pr-flow', kind: 'mod', source: './mods/pr-flow' },
  { id: 'flow-guard', kind: 'mod', source: './mods/flow-guard-opencode', delivery: { claude: false, codex: false } },
]
const hooks = { claude: ['flow-guard.js'], codex: ['flow-guard.js'] }
const hook = { hook: 'rules/hooks/flow-guard.js' }
const core = { core: 'core.ts', mod: 'pr-flow' }
const doc = (agents: object) => ({ guards: [{ id: 'g', agents }] })
const check = (agents: object, { exists = () => true, list = entries } = {}) =>
  checkGuards(list, doc(agents), exists, hooks).map(finding => finding.message)

describe('таблица защит', () => {
  test('корректная защита проходит', () => {
    assert.deepEqual(check({ claude: hook, codex: hook, opencode: core }), [])
  })

  test('U19 пропущенный агент назван вместе с защитой', () => {
    assert.match(check({ claude: hook, codex: hook }).join(), /«g».*opencode/)
  })

  test('U20 пустая причина отказа не принимается', () => {
    assert.equal(check({ claude: hook, codex: hook, opencode: { unsupported: ' ' } }).length, 1)
    assert.equal(check({ claude: hook, codex: hook, opencode: { unsupported: 'нет API' } }).length, 0)
  })

  test('U21 заявленная реализация должна быть подключена', () => {
    const ok = { claude: hook, codex: hook, opencode: { plugin: 'flow-guard' } }
    assert.equal(check(ok, { exists: () => false }).length, 3)
    assert.match(check({ ...ok, claude: { hook: 'rules/hooks/other.js' } }).join(), /адаптер/)
    const excluded = [{ ...entries[0], delivery: { codex: false } }, entries[1]]
    assert.match(check({ ...ok, codex: core }, { list: excluded }).join(), /не доставляется/)
    assert.match(check({ ...ok, opencode: { plugin: 'нет-такого' } }).join(), /не доставляется/)
  })

  test('хук адаптера, которого нет в таблице, отклоняется', () => {
    const unlisted = { claude: core, codex: hook, opencode: { plugin: 'flow-guard' } }
    assert.match(check(unlisted).join(), /flow-guard\.js.*нет в таблице/)
  })

  test('U22 таблица самого кита проходит', () => {
    assert.deepEqual(validate(repo).findings.filter(finding => finding.check === 'guards'), [])
  })

  const temp = mkdtempSync(join(tmpdir(), 'guards-'))
  after(() => rmSync(temp, { recursive: true, force: true }))

  test('U19 удалённая таблица не проходит молча', () => {
    cpSync(repo, temp, { recursive: true, filter: path => !/\/(\.git|node_modules|tmp|guards\.json)$/.test(path) })
    assert.ok(validate(temp).findings.some(finding => finding.check === 'guards'))
  })
})
