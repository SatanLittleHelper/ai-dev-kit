import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { doctorRun, editJson, editText, KIT, project, read, removeHook, write } from './doctor-support.mts'

const ID = 'codex:written:agents-md'

function stale(prettier: boolean): { root: string; current: string } {
  const root = project()
  if (prettier) write(root, '.prettierrc', '{}')
  write(root, `${KIT}/rules/core.md`, `${read(root, `${KIT}/rules/core.md`)}\nНовое правило.\n`)
  return { root, current: read(root, 'AGENTS.md') }
}

const SETTINGS = '.claude/settings.json'
const IMPORT = `@${KIT}/rules/RULES.md`
const SKILLS = `./${KIT}/plugins/kit/skills`
const BUTTONS = `./${KIT}/mods/quick-actions-opencode`

const claudeHooks = [
  ['PreToolUse', 'enforce-commit-rules.js'], ['SessionStart', 'kit-sync.js'], ['SessionStart', 'flow-guard.js'],
  ['Stop', 'flow-guard.js'], ['PreToolUse', 'flow-guard.js'], ['PreToolUse', 'jira-guard.js'],
]
const codexHooks = claudeHooks.slice(1)

const breaks: [string, string, (root: string) => void, string?][] = [
  ['claude:written:import', 'CLAUDE.md', root => editText(root, 'CLAUDE.md', IMPORT)],
  ['claude:written:marketplace', SETTINGS, root => editJson(root, SETTINGS, d => delete d.extraKnownMarketplaces['ai-dev-kit'])],
  ...claudeHooks.map(([event, marker]): [string, string, (root: string) => void] =>
    [`claude:written:hook:${event}:${marker}`, SETTINGS, root => removeHook(root, SETTINGS, event, marker)]),
  ...codexHooks.map(([event, marker]): [string, string, (root: string) => void] =>
    [`codex:written:hook:${event}:${marker}`, '.codex/hooks.json', root => removeHook(root, '.codex/hooks.json', event, marker)]),
  ['claude:written:plugin:kit@ai-dev-kit', SETTINGS, root => editJson(root, SETTINGS, d => delete d.enabledPlugins['kit@ai-dev-kit'])],
  ['codex:written:plugin:kit@ai-dev-kit', '.codex/config.toml',
    root => editText(root, '.codex/config.toml', '[plugins."kit@ai-dev-kit"]\nenabled = true\n')],
  ['codex:written:agents-md', 'AGENTS.md', root => write(root, 'AGENTS.md', '# Проект\n')],
  [`opencode:written:skills:${SKILLS}`, 'opencode.jsonc', root => editJson(root, 'opencode.jsonc', d => { d.skills = [] })],
  ['opencode:written:command:roadmap', 'opencode.jsonc', root => editJson(root, 'opencode.jsonc', d => delete d.commands.roadmap)],
  ['opencode:written:command:pr-dashboard', 'opencode.jsonc',
    root => editJson(root, 'opencode.jsonc', d => delete d.commands['pr-dashboard'])],
  [`opencode:written:plugins:${BUTTONS}`, 'opencode.jsonc', root => editJson(root, 'opencode.jsonc', d => { d.plugins = [] }), 'warning'],
  ['claude:written:dependency:superpowers@superpowers-marketplace', SETTINGS,
    root => editJson(root, SETTINGS, d => delete d.enabledPlugins['superpowers@superpowers-marketplace'])],
]


describe('doctor: AGENTS.md', () => {
  test('U11: отсутствие каждой записи находится', () => {
    for (const [id, file, breakIt, status = 'error'] of breaks) {
      const root = project()
      breakIt(root)
      const r = doctorRun(root)
      assert.equal(r.status(id), status, id)
      assert.match(r.find(id).message, new RegExp(file.replaceAll('.', '\\.')), id)
      const neighbors = doctorRun(project()).report().checks.filter((c: { id: string; layer: string }) => c.id !== id && c.layer === 'written')
      for (const neighbor of neighbors) assert.equal(r.status(neighbor.id), neighbor.status, neighbor.id)
    }
  })
  test('U12: устаревший блок даёт предупреждение', () => {
    const r = doctorRun(stale(false).root)
    assert.equal(r.status(ID), 'warning')
    assert.equal(r.code, 0)
  })

  test('U29: переформатированный блок актуален', () => {
    const root = project()
    write(root, '.prettierrc', '{}')
    editText(root, 'AGENTS.md', /\n\n/, '\n\n\n')
    const current = read(root, 'AGENTS.md')
    const r = doctorRun(root, { on: line => line.includes('/node_modules/.bin/prettier ') ? { stdout: current } : undefined })
    assert.equal(r.status(ID), 'ok')
  })

  test('U30: Prettier недоступен', () => {
    const r = doctorRun(stale(true).root, { on: line => line.includes('/node_modules/.bin/prettier ') ? { code: 1, stderr: 'not found' } : undefined })
    assert.equal(r.status(ID), 'unchecked')
    assert.match(r.find(ID).message, /not found/)
  })

  test('U31: устаревший блок виден и с Prettier', () => {
    const r = doctorRun(stale(true).root)
    assert.equal(r.status(ID), 'warning')
  })
})
