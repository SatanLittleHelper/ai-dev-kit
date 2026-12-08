import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { projectArtifacts, type Adapter } from '../src/adapter.mts'
import { createClaudeAdapter } from '../src/adapters/claude.mts'
import { createCodexAdapter } from '../src/adapters/codex.mts'
import { createOpenCodeAdapter } from '../src/adapters/opencode.mts'
import {
  CLAUDE_FILES, CODEX_FILES, entries, expected, installClaude, installCodex, KIT, kitFiles, makeProject, run, snapshot,
} from './adapter-support.mts'
import { REPO_ROOT } from './fixtures.mts'

const FILES = ['opencode.jsonc', 'AGENTS.md']
const adapters: Adapter[] = [createClaudeAdapter(), createCodexAdapter(), createOpenCodeAdapter()]

function assertParity(seed: Record<string, string>): { root: string; files: Record<string, string> } {
  const root = makeProject(seed)
  const before = snapshot(root, FILES)
  const want = expected(before, projectArtifacts(createOpenCodeAdapter(), entries(), { ...kitFiles(), ...before }))
  run(root, 'mods/install-opencode.sh')
  const files = snapshot(root, FILES)
  assert.deepEqual(want, files)
  return { root, files }
}

test('I6 пустой проект: адаптер повторяет install-opencode.sh', () => {
  const config = JSON.parse(assertParity({}).files['opencode.jsonc'])
  assert.deepEqual(config.skills, [`./${KIT}/plugins/kit/skills`])
  assert.deepEqual(config.plugins, [`./${KIT}/mods/quick-actions-opencode`, `./${KIT}/mods/pr-flow-opencode`, `./${KIT}/mods/jira-guard-opencode`, `./${KIT}/mods/flow-guard-opencode`])
})

test('I3 проект с одними кнопками получает pr-flow', () => {
  const { files } = assertParity({ 'opencode.jsonc': `{ "plugins": ["./${KIT}/mods/quick-actions-opencode"] }\n` })
  assert.deepEqual(JSON.parse(files['opencode.jsonc']).plugins, [`./${KIT}/mods/quick-actions-opencode`, `./${KIT}/mods/pr-flow-opencode`, `./${KIT}/mods/jira-guard-opencode`, `./${KIT}/mods/flow-guard-opencode`])
})

test('I7 свой JSONC с командой roadmap и источником скиллов сохраняется', () => {
  const { files } = assertParity({
    'opencode.jsonc': '{\n  // мой конфиг\n  "skills": ["./mine"],\n  "commands": { "roadmap": { "template": "своё" }, },\n}\n',
  })
  const config = JSON.parse(files['opencode.jsonc'])
  assert.equal(config.skills[0], './mine')
  assert.equal(config.commands.roadmap.template, 'своё')
})

test('I8 повторный прогон на обоих путях ничего не меняет', () => {
  const cases = [
    { adapter: createClaudeAdapter(), files: CLAUDE_FILES, install: (root: string) => installClaude(root) },
    { adapter: createCodexAdapter(), files: CODEX_FILES, install: (root: string) => installCodex(root) },
    { adapter: createOpenCodeAdapter(), files: FILES, install: (root: string) => run(root, 'mods/install-opencode.sh') },
  ]
  for (const { adapter, files, install } of cases) {
    // Строку импорта в CLAUDE.md добавляет setup.sh, установщики её не трогают.
    const root = makeProject(adapter.id === 'claude' ? { 'CLAUDE.md': `\n@${KIT}/rules/RULES.md\n` } : {})
    install(root)
    const first = snapshot(root, files)
    assert.deepEqual(projectArtifacts(adapter, entries(), { ...kitFiles(), ...first }), [], adapter.id)
    assert.deepEqual(expected({}, projectArtifacts(adapter, entries(), kitFiles())), first, adapter.id)
    install(root)
    assert.deepEqual(snapshot(root, files), first, adapter.id)
  }
})

test('U1 на готовом проекте ни один адаптер не возвращает артефакты', () => {
  for (const adapter of adapters) {
    const initial = projectArtifacts(adapter, entries(), kitFiles())
    assert.ok(initial.length > 0, `${adapter.id}: пустой проект требует настройки`)
    const ready = expected(kitFiles(), initial)
    assert.deepEqual(projectArtifacts(adapter, entries(), ready), [], adapter.id)
  }
})

test('U3 новый мод из реестра появляется без правки адаптеров', () => {
  const all = [...entries(), { id: 'new-mod', kind: 'mod', source: './mods/new-mod' }]
  const claude = projectArtifacts(createClaudeAdapter(), all, {})
  const settingsFile = claude.find(a => a.path === '.claude/settings.json')
  assert.ok(settingsFile, 'адаптер создаёт .claude/settings.json')
  const settings = JSON.parse(settingsFile.content)
  assert.equal(settings.enabledPlugins['new-mod@ai-dev-kit'], true)
  const opencode = projectArtifacts(createOpenCodeAdapter(), all, kitFiles())
  const configFile = opencode.find(a => a.path === 'opencode.jsonc')
  assert.ok(configFile, 'адаптер создаёт opencode.jsonc')
  const config = JSON.parse(configFile.content)
  assert.ok(config.plugins.includes(`./${KIT}/mods/new-mod`))
})

test('U5 путь к киту и репозиторий берутся из параметров', () => {
  const options = { kitPath: 'vendor/kit', repo: 'acme/kit' }
  const claude = projectArtifacts(createClaudeAdapter(options), entries(), {})
  const settingsFile = claude.find(a => a.path === '.claude/settings.json')
  assert.ok(settingsFile, 'адаптер создаёт .claude/settings.json')
  const settings = JSON.parse(settingsFile.content)
  assert.equal(settings.extraKnownMarketplaces['ai-dev-kit'].source.repo, 'acme/kit')
  const opencode = projectArtifacts(createOpenCodeAdapter(options), entries(), kitFiles('vendor/kit'))
  const configFile = opencode.find(a => a.path === 'opencode.jsonc')
  assert.ok(configFile, 'адаптер создаёт opencode.jsonc')
  const config = JSON.parse(configFile.content)
  assert.deepEqual(config.skills, ['./vendor/kit/plugins/kit/skills'])
  assert.deepEqual(config.plugins, ['./vendor/kit/mods/quick-actions-opencode', './vendor/kit/mods/pr-flow-opencode', './vendor/kit/mods/jira-guard-opencode', './vendor/kit/mods/flow-guard-opencode'])
  assert.match(claude.find(a => a.path === 'CLAUDE.md')?.content ?? '', /@vendor\/kit\/rules\/RULES\.md/)
})

test('U8 битый opencode.jsonc даёт ошибку с путём и ни одного артефакта', () => {
  assert.throws(
    () => projectArtifacts(createOpenCodeAdapter(), entries(), { ...kitFiles(), 'opencode.jsonc': '{ "skills": [' }),
    /opencode\.jsonc/,
  )
})

test('U16 opencode.jsonc из одних комментариев не перезаписывается', () => {
  assert.throws(
    () => projectArtifacts(createOpenCodeAdapter(), entries(), { ...kitFiles(), 'opencode.jsonc': '// мои заметки\n' }),
    /opencode\.jsonc/,
  )
})

test('U14 все три адаптера в каталоге готовы', () => {
  const result = dispatch(['adapters'], REPO_ROOT)
  assert.deepEqual(
    JSON.parse(result.stdout).map((a: { id: string; status: string }) => [a.id, a.status]),
    [['claude', 'ready'], ['codex', 'ready'], ['opencode', 'ready']],
  )
})
