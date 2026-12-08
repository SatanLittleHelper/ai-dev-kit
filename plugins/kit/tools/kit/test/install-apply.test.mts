import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { projectArtifacts } from '../src/adapter.mts'
import { createClaudeAdapter } from '../src/adapters/claude.mts'
import { createCodexAdapter } from '../src/adapters/codex.mts'
import { createOpenCodeAdapter } from '../src/adapters/opencode.mts'
import { loadRegistry } from '../src/registry.mts'
import type { RegistryEntry } from '../src/types.mts'
import { applyArtifacts, readExistingFiles } from '../src/install/apply.mts'
import { bareProject, editJson, KIT, project, read, treeSnapshot, write } from './doctor-support.mts'

const SETTINGS = '.claude/settings.json'
const MANAGED = ['.claude/settings.json', '.codex/config.toml', '.codex/hooks.json', 'AGENTS.md', 'CLAUDE.md', 'opencode.jsonc']

const sorted = (list: string[]): string[] => [...list].sort()

function kitEntries(root: string): RegistryEntry[] {
  const registry = loadRegistry(join(root, KIT))
  if (!registry.ok) throw new Error(registry.message)
  return registry.entries as RegistryEntry[]
}

describe('install: применение артефактов (инвариант писателя)', () => {
  test('U8 обнажённый корень: managed-файлы claude побайтно равны артефактам адаптера', () => {
    const root = bareProject()
    const entries = kitEntries(root)
    const want = projectArtifacts(createClaudeAdapter({ kitPath: KIT, stackPlugins: [] }), entries, readExistingFiles(root, entries))
    const result = applyArtifacts(root, ['claude'], entries, [])
    assert.ok(want.length > 0, 'адаптер claude обязан чего-то касаться на обнажённом корне')
    assert.deepEqual(sorted(result.created), sorted(want.map(({ path }) => path)))
    assert.deepEqual(result.changed, [])
    for (const { path, content } of want) assert.equal(read(root, path), content, path)
    assert.equal(existsSync(join(root, '.codex')), false)
    assert.equal(existsSync(join(root, 'opencode.jsonc')), false)
  })

  test('U9 добавка машинного шага до записи не стирается, а объединяется', () => {
    const root = bareProject()
    const entries = kitEntries(root)
    applyArtifacts(root, ['claude'], entries, [])
    // так же ведёт себя Runner-побочка: install-mods дописывает ключ в существующий файл
    const injected = JSON.parse(read(root, SETTINGS))
    injected.permissions = { defaultMode: 'acceptEdits' }
    write(root, SETTINGS, `${JSON.stringify(injected, null, 2)}\n`)
    applyArtifacts(root, ['claude'], entries, [])
    const after = JSON.parse(read(root, SETTINGS))
    assert.deepEqual(after.permissions, { defaultMode: 'acceptEdits' }, 'добавка машинной команды сохранена')
    assert.equal(after.enabledPlugins['kit@ai-dev-kit'], true, 'значения адаптера присутствуют')
    assert.ok(after.hooks?.SessionStart, 'значения адаптера присутствуют')
  })

  test('U10 обнажённый корень: codex+opencode со стеком пишут свои артефакты побайтно', () => {
    const root = bareProject()
    const entries = kitEntries(root)
    const stack = ['angular-best-practices']
    const snapshotBefore = readExistingFiles(root, entries)
    const wantCodex = projectArtifacts(createCodexAdapter({ kitPath: KIT, stackPlugins: stack }), entries, snapshotBefore)
    const wantOpenCode = projectArtifacts(
      createOpenCodeAdapter({ kitPath: KIT }), entries,
      { ...snapshotBefore, ...Object.fromEntries(wantCodex.map(({ path, content }) => [path, content])) },
    )
    const result = applyArtifacts(root, ['codex', 'opencode'], entries, stack)
    assert.deepEqual(
      sorted(result.created),
      sorted(['.codex/config.toml', '.codex/hooks.json', 'AGENTS.md', 'opencode.jsonc']),
    )
    for (const { path, content } of [...wantCodex, ...wantOpenCode]) assert.equal(read(root, path), content, path)
    assert.equal(existsSync(join(root, '.claude/settings.json')), false)
    assert.equal(existsSync(join(root, 'CLAUDE.md')), false)
  })

  test('U11 повторный apply на настроенном дереве — холостой прогон', () => {
    const root = project()
    const entries = kitEntries(root)
    const tree = treeSnapshot(root)
    const result = applyArtifacts(root, ['claude', 'codex', 'opencode'], entries, [])
    assert.deepEqual(result.created, [])
    assert.deepEqual(result.changed, [])
    assert.deepEqual(sorted(result.unchanged), sorted(MANAGED))
    assert.deepEqual(treeSnapshot(root), tree, 'дерево не изменилось')
  })

  test('U36 исключение delivery.claude не появляется в settings.json', () => {
    const root = bareProject()
    const entries = kitEntries(root).map(entry =>
      entry.id === 'quick-actions' || entry.id === 'angular-best-practices'
        ? { ...entry, delivery: { ...entry.delivery, claude: false } }
        : entry)
    applyArtifacts(root, ['claude'], entries, ['angular-best-practices'])
    const settings = JSON.parse(read(root, SETTINGS))
    assert.equal('quick-actions@ai-dev-kit' in settings.enabledPlugins, false, 'исключённый мод не доставлен')
    assert.equal('angular-best-practices@ai-dev-kit' in settings.enabledPlugins, false, 'исключённый стековый плагин не доставлен')
    assert.equal(settings.enabledPlugins['kit@ai-dev-kit'], true)
  })

  test('U37 посторонний пользовательский ключ сохранён, управляемые значения на месте', () => {
    const root = project()
    editJson(root, SETTINGS, doc => { doc.permissions = { defaultMode: 'plan' } })
    const entries = kitEntries(root)
    const result = applyArtifacts(root, ['claude'], entries, [])
    assert.deepEqual(result.changed, [], 'настроенный файл не переписан')
    const after = JSON.parse(read(root, SETTINGS))
    assert.deepEqual(after.permissions, { defaultMode: 'plan' })
    assert.equal(after.extraKnownMarketplaces['ai-dev-kit'].autoUpdate, true, 'управляемые значения на месте')
  })
})
