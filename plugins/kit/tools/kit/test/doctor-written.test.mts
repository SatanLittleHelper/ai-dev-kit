import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { doctorRun, editJson, editText, project, read, removeHook, write } from './doctor-support.mts'

const IMPORT = '@.claude/ai-dev-kit/rules/RULES.md'
const SETTINGS = '.claude/settings.json'
const SKILLS = './.claude/ai-dev-kit/plugins/kit/skills'
const BUTTONS = './.claude/ai-dev-kit/mods/quick-actions-opencode'
const choose = (root: string, ...agents: string[]) =>
  write(root, '.claude/dev-conventions.json', JSON.stringify({ kit: { agents } }))
const agentsOf = (r: ReturnType<typeof doctorRun>) =>
  [...new Set(r.report().checks.map((c: { agent: string | null }) => c.agent).filter(Boolean))].sort()

describe('doctor: записанное состояние', () => {
  test('U3: ошибка даёт код 1', () => {
    const root = project()
    editText(root, 'CLAUDE.md', IMPORT)
    const r = doctorRun(root)
    assert.equal(r.code, 1)
    assert.deepEqual(r.problems().map((c: { id: string }) => c.id), ['claude:written:import'])
  })

  test('U8: --agents важнее kit.agents', () => {
    const root = project()
    choose(root, 'claude', 'codex')
    const before = read(root, '.claude/dev-conventions.json')
    const r = doctorRun(root, {}, ['--agents', 'opencode'])
    assert.deepEqual(r.report().agents, ['opencode'])
    assert.deepEqual(agentsOf(r), ['opencode'])
    assert.equal(read(root, '.claude/dev-conventions.json'), before)
  })

  test('U9: берётся сохранённый выбор', () => {
    const root = project()
    choose(root, 'codex')
    const r = doctorRun(root)
    assert.deepEqual(r.report().agents, ['codex'])
    assert.deepEqual(agentsOf(r), ['codex'])
  })

  test('U10: без выбора агенты по файлам', () => {
    for (const [codex, opencode, expected] of [
      [false, true, ['claude', 'opencode']],
      [true, false, ['claude', 'codex']],
      [true, true, ['claude', 'codex', 'opencode']],
      [false, false, ['claude']],
    ] as const) {
      const root = project()
      if (!codex) rmSync(join(root, '.codex'), { recursive: true })
      if (!opencode) rmSync(join(root, 'opencode.jsonc'))
      const r = doctorRun(root)
      assert.deepEqual(r.report().agents, expected)
      assert.deepEqual(agentsOf(r), expected)
      assert.equal(r.report().agentsFrom, 'files')
      assert.notEqual(r.report().result, 'needs-input')
    }
  })


  test('U13: отключённый плагин не ошибка', () => {
    const root = project()
    editJson(root, SETTINGS, d => { d.enabledPlugins['kit@ai-dev-kit'] = false })
    editText(root, '.codex/config.toml', '[plugins."kit@ai-dev-kit"]\nenabled = true', '[plugins."kit@ai-dev-kit"]\nenabled = false')
    const r = doctorRun(root)
    for (const agent of ['claude', 'codex']) {
      const c = r.find(`${agent}:written:plugin:kit@ai-dev-kit`)
      assert.equal(c.status, 'ok')
      assert.match(c.message, /отключён/)
      assert.equal(r.status(`${agent}:confirmed:installed:kit@ai-dev-kit`), undefined)
    }
  })

  test('U14: стековый плагин только своему стеку', () => {
    const root = project()
    write(root, 'package.json', '{"dependencies":{"@nestjs/core":"1"}}')
    const ids = doctorRun(root).problems().map((c: { id: string }) => c.id)
    assert.ok(ids.includes('claude:written:plugin:nestjs-best-practices@ai-dev-kit'))
    assert.ok(ids.every((id: string) => id.includes('nestjs-best-practices')), ids.join())
  })

  test('U28: битый конфиг не прерывает диагностику', () => {
    const root = project()
    write(root, SETTINGS, '{ нет')
    const r = doctorRun(root)
    assert.equal(r.code, 1)
    assert.match(r.find('claude:written:config:.claude/settings.json').message, /\.claude\/settings\.json/)
    assert.equal(r.status('codex:written:plugin:kit@ai-dev-kit'), 'ok')

    const codex = project()
    for (const source of ['[plugins', 'plugins = { "kit@ai-dev-kit" = { enabled = "yes" } }']) {
      write(codex, '.codex/config.toml', source)
      const broken = doctorRun(codex)
      assert.equal(broken.status('codex:written:config:.codex/config.toml'), 'error')
      assert.equal(broken.status('claude:written:marketplace'), 'ok')
    }
  })

  test('TOML: секция с комментарием сохраняет явное отключение', () => {
    const root = project()
    const file = '.codex/config.toml'
    editText(root, file, '[plugins."kit@ai-dev-kit"]\nenabled = true',
      '[plugins."kit@ai-dev-kit"] # пользовательский комментарий\nenabled = false')
    const before = read(root, file)
    const r = doctorRun(root)
    assert.equal(r.status('codex:written:plugin:kit@ai-dev-kit'), 'ok')
    assert.match(r.find('codex:written:plugin:kit@ai-dev-kit').message, /отключён/)
    assert.equal(read(root, file), before)
  })

  test('TOML: для inline-таблицы предлагается ручное действие', () => {
    const root = project()
    write(root, '.codex/config.toml', 'plugins = { "pr-flow@ai-dev-kit" = { enabled = true } }\n')
    const r = doctorRun(root)
    const id = 'codex:written:plugin:kit@ai-dev-kit'
    assert.equal(r.status(id), 'error')
    assert.match(r.find(id).fix, /\.codex\/config\.toml.*kit@ai-dev-kit/)
    assert.doesNotMatch(r.find(id).fix, /install-codex-plugins/)
  })
})
