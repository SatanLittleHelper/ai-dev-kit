import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { chosen, emptyDir, project, read, update } from './update-support.mts'

const ROOT_ONLY = ['git rev-parse --show-toplevel']
const CONFIG = '.claude/dev-conventions.json'

describe('kit update: предусловия и выбор агентов', () => {
  test('U1 без submodule команда ничего не делает', () => {
    const root = emptyDir()
    const r = update(root, ['--agents', 'claude'])
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /ai-dev-kit/)
    // диагностика отсутствия кита — тоже только чтения git
    assert.deepEqual(r.calls, [...ROOT_ONLY, 'git ls-files --stage -- .claude/ai-dev-kit'])
    assert.deepEqual(readdirSync(root), [])
  })

  test('U2 корень проекта находится из вложенного каталога', () => {
    const root = project(chosen('claude'))
    const cwd = join(root, 'src/app')
    mkdirSync(cwd, { recursive: true })
    const r = update(root, [], { cwd })
    assert.equal(r.code, 0, r.stdout)
    assert.deepEqual([...new Set(r.cwds.slice(1))], [root])
    assert.equal(existsSync(join(cwd, '.claude')), false)
  })

  test('U3 следующие шаги выполняет обновлённая копия, один раз', () => {
    const r = update(project(chosen('claude')))
    const relaunch = r.calls.filter(line => line.startsWith('node '))
    assert.deepEqual(relaunch, ['node plugins/kit/tools/kit/cli/main.mts update --from-sha aaa'])
    const pulled = r.calls.indexOf('git submodule update --init --remote .claude/ai-dev-kit')
    assert.ok(pulled >= 0 && pulled < r.calls.indexOf(relaunch[0]))
    assert.equal(r.report().submodule.before, 'aaa')
  })

  test('U4 ошибка обновления submodule останавливает команду', () => {
    const r = update(project(chosen('claude')), [], {
      on: line => line.startsWith('git submodule') ? { code: 1, stderr: 'network down' } : undefined,
    })
    assert.equal(r.code, 1)
    assert.deepEqual(r.report().steps.map((s: { id: string }) => s.id), ['submodule'])
    assert.equal(r.step('submodule').status, 'failed')
    assert.match(r.step('submodule').output, /network down/)
    assert.deepEqual(r.calls.filter(line => /^(node|bash) /.test(line)), [])
  })

  test('U5 без выбора команда спрашивает и ничего не меняет', () => {
    const root = project()
    const r = update(root)
    assert.equal(r.code, 2)
    assert.equal(r.report().result, 'needs-input')
    assert.ok(r.report().question)
    assert.deepEqual(r.report().agents, ['claude', 'codex', 'opencode'].map(id => ({ id, selected: true })))
    assert.deepEqual(r.calls, ROOT_ONLY)
    assert.equal(existsSync(join(root, CONFIG)), false)
  })

  test('U6 --agents сохраняет выбор и не трогает остальные настройки', () => {
    const other = { ticketPrefix: 'ACD', sidecar: { review: { agent: 'codex' } } }
    const root = project({ [CONFIG]: JSON.stringify(other) })
    const r = update(root, ['--agents', 'claude,codex'])
    assert.equal(r.code, 0, r.stdout)
    assert.deepEqual(JSON.parse(read(root, CONFIG)), { ...other, kit: { agents: ['claude', 'codex'] } })
  })

  test('U7 сохранённый выбор используется без вопроса', () => {
    const r = update(project(chosen('codex')))
    assert.equal(r.report().result, 'ok')
    assert.equal(r.step('codex-plugins').status, 'ok')
    assert.equal(r.step('claude-plugins').status, 'skipped')
  })

  test('U8 локальный файл имеет приоритет и ничего не переписывается', () => {
    const shared = chosen('claude', 'codex', 'opencode')[CONFIG]
    const local = JSON.stringify({ kit: { agents: ['opencode'] } })
    const root = project({ [CONFIG]: shared, '.claude/dev-conventions.local.json': local })
    const r = update(root)
    assert.equal(r.step('opencode').status, 'ok')
    assert.equal(r.step('claude-plugins').status, 'skipped')
    assert.equal(r.step('codex-plugins').status, 'skipped')
    assert.equal(read(root, CONFIG), shared)
    assert.equal(read(root, '.claude/dev-conventions.local.json'), local)
  })

  test('U9 неверный список отклоняется', () => {
    for (const [value, reason] of [['', /пустой/], ['cursor', /cursor/]] as const) {
      const root = project()
      const r = update(root, ['--agents', value])
      assert.equal(r.code, 2)
      assert.match(r.report().reason, reason)
      assert.deepEqual(r.calls, ROOT_ONLY)
      assert.equal(existsSync(join(root, CONFIG)), false)
    }
  })

  test('U10 повреждённый файл настроек не перезаписывается', () => {
    const root = project({ [CONFIG]: '{ broken' })
    const r = update(root, ['--agents', 'claude'])
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /dev-conventions\.json/)
    assert.equal(read(root, CONFIG), '{ broken')
    assert.deepEqual(r.calls, ROOT_ONLY)
  })
})
