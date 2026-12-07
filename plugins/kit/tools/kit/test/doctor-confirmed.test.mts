import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { CODEX_PLUGINS, doctorRun, editJson, KIT, PLUGINS, project, type Fake } from './doctor-support.mts'

const KIT_PLUGIN = 'claude:confirmed:installed:kit@ai-dev-kit'
const user = (ids: string[]) => ids.map(id => ({ id, scope: 'user' }))
const without = (id: string) => PLUGINS.filter(item => item !== id)

describe('doctor: подтверждённое состояние', () => {
  test('U1: чистый проект даёт код 0', () => {
    const r = doctorRun(project())
    assert.deepEqual(r.problems(), [])
    assert.equal(r.code, 0)
    assert.equal(r.report().result, 'ok')
    assert.equal(r.status(KIT_PLUGIN), 'ok')
  })

  test('U2: предупреждения и непроверенное не меняют код', () => {
    const root = project()
    editJson(root, 'opencode.jsonc', d => { d.plugins = [] })
    const r = doctorRun(root, { missing: ['codex'] })
    assert.equal(r.code, 0)
    assert.equal(r.status(`opencode:written:plugins:./${KIT}/mods/quick-actions-opencode`), 'warning')
    assert.equal(r.status('codex:confirmed:installed:kit@ai-dev-kit'), 'unchecked')
  })

  test('U15: записанная настройка требует стековый плагин', () => {
    const root = project()
    editJson(root, '.claude/settings.json', d => { d.enabledPlugins['angular-best-practices@ai-dev-kit'] = true })
    const r = doctorRun(root)
    assert.equal(r.status('claude:confirmed:installed:angular-best-practices@ai-dev-kit'), 'error')
  })

  test('U16: записан, но не установлен', () => {
    const r = doctorRun(project(), { claude: user(without('kit@ai-dev-kit')), codex: ['pr-flow@ai-dev-kit'] })
    for (const agent of ['claude', 'codex']) {
      assert.equal(r.status(`${agent}:written:plugin:kit@ai-dev-kit`), 'ok')
      assert.equal(r.status(`${agent}:confirmed:installed:kit@ai-dev-kit`), 'error')
    }
  })

  for (const [name, entry, status] of [
    ['U17: установка для другого проекта не считается', () => ({ scope: 'project', projectPath: '/other' }), 'error'],
    ['U18: установка на уровне пользователя считается', () => ({ scope: 'user' }), 'ok'],
    ['U19: установка для текущего проекта считается', (root: string) => ({ scope: 'project', projectPath: root }), 'ok'],
  ] as const) {
    test(name, () => {
      const root = project()
      const claude = [...user(without('kit@ai-dev-kit')), { id: 'kit@ai-dev-kit', ...entry(root) }]
      assert.equal(doctorRun(root, { claude }).status(KIT_PLUGIN), status)
    })
  }

  test('U19.1: запись с неизвестным scope игнорируется, список не обесценивается', () => {
    const root = project()
    const claude = [...user(PLUGINS), { id: 'transient@inline', scope: 'session' }]
    assert.equal(doctorRun(root, { claude }).status(KIT_PLUGIN), 'ok')
  })

  test('U20: нет CLI агента', () => {
    for (const agent of ['claude', 'codex', 'opencode']) {
      const r = doctorRun(project(), { missing: [agent] })
      assert.equal(r.status(`${agent}:confirmed:cli`), 'warning')
      const installed = r.report().checks.filter((c: { id: string }) => c.id.includes(':confirmed:installed:'))
      assert.deepEqual(installed.map((c: { id: string }) => c.id).sort(), [
        ...PLUGINS.map(id => `claude:confirmed:installed:${id}`),
        ...CODEX_PLUGINS.map(id => `codex:confirmed:installed:${id}`),
      ].sort())
      for (const c of installed) {
        assert.equal(c.status, c.agent === agent ? 'unchecked' : 'ok', c.id)
        if (c.agent === agent) assert.match(c.message, new RegExp(`CLI ${agent} не найден`))
      }
    }
  })

  test('U21: сбой команды списка плагинов', () => {
    for (const agent of ['claude', 'codex'] as const) {
      const other = agent === 'claude' ? 'codex' : 'claude'
      for (const failure of [{ code: 1, stderr: 'boom' }, { code: 1, stderr: 'ETIMEDOUT' }, { stdout: '{"x":1}' },
        { stdout: agent === 'claude' ? '[{}]' : '{"installed":[{"pluginId":"kit@ai-dev-kit"}]}' }]) {
        const fake: Fake = { on: line => line.startsWith(`${agent} plugin list`) ? failure : undefined }
        const r = doctorRun(project(), fake)
        const c = r.find(`${agent}:confirmed:installed:kit@ai-dev-kit`)
        assert.equal(c.status, 'unchecked')
        assert.match(c.message, /plugin list/)
        assert.equal(r.status(`${other}:confirmed:installed:kit@ai-dev-kit`), 'ok')
        assert.ok(r.calls.filter(call => call.line.includes('plugin list')).every(call => call.timeout! > 0))
      }
    }
  })

  test('U22: нет файла, на который ссылается конфиг', () => {
    for (const [path, id] of [
      ['rules/base/naming.md', 'claude:confirmed:file:rules/base/naming.md'],
      ['rules/hooks/flow-guard.js', 'claude:confirmed:file:rules/hooks/flow-guard.js'],
      ['plugins/kit/skills', `opencode:confirmed:file:plugins/kit/skills`],
      ['mods/quick-actions-opencode', 'opencode:confirmed:file:mods/quick-actions-opencode'],
      ['plugins/kit/skills/roadmap/SKILL.md', 'opencode:confirmed:file:plugins/kit/skills/roadmap/SKILL.md'],
    ]) {
      const root = project()
      rmSync(join(root, KIT, path), { recursive: true })
      const r = doctorRun(root)
      assert.equal(r.status(id), 'error', id)
      assert.ok(r.find(id).message.includes(path), id)
    }
  })

  test('U23: внешние зависимости', () => {
    for (const [fake, id] of [
      [{ claude: user(without('superpowers@superpowers-marketplace')) }, 'claude:confirmed:installed:superpowers@superpowers-marketplace'],
      [{ claude: user(without('plannotator@plannotator')) }, 'claude:confirmed:installed:plannotator@plannotator'],
      [{ missing: ['plannotator'] }, 'claude:confirmed:plannotator-cli'],
    ] as const) {
      const r = doctorRun(project(), fake as Fake)
      assert.deepEqual(r.problems().map((c: { id: string }) => c.id), [id])
      assert.equal(r.status(id), 'error')
    }
  })
})
