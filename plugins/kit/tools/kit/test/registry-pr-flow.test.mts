import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { channelSource, projectBasePlugins } from '../src/project.mts'
import type { RegistryEntry } from '../src/types.mts'
import { ROOT, sandbox } from './sandbox.mts'

const read = (path: string, root = ROOT) => JSON.parse(readFileSync(join(root, path), 'utf8'))
const entries = (): RegistryEntry[] => read('registry/components.json').components
const validate = (dir: string) => { const r = dispatch(['registry', 'validate'], dir); return { code: r.code, text: `${r.stdout}${r.stderr}` } }

describe('реестр: PR-flow', () => {
  test('U8: мод pr-flow-opencode доставляется только OpenCode', () => {
    const entry = entries().find(item => item.id === 'pr-flow-opencode')
    assert.ok(entry, 'в реестре нет отдельной записи мода pr-flow-opencode')
    assert.equal(entry.delivery?.claude, false)
    assert.equal(entry.delivery?.codex, false)
    assert.equal(channelSource(entry, 'opencode'), './mods/pr-flow-opencode')
    assert.equal(entries().filter(item => item.kind === 'mod' && item.id === 'pr-flow').length, 0)
  })

  test('U9: защита commit-message привязана к носителю канала', () => {
    const commit = read('registry/guards.json').guards.find((g: { id: string }) => g.id === 'commit-message')
    assert.equal(commit.agents.claude.mod, 'kit')
    assert.equal(commit.agents.codex.mod, 'kit')
    assert.equal(commit.agents.opencode.mod, 'pr-flow-opencode')
    assert.equal(validate(ROOT).code, 0)
  })

  test('U10: публичный валидатор отвергает разрыв связи защиты', t => {
    const dir = sandbox(t)
    assert.equal(validate(dir).code, 0)
    const original = (path: string) => readFileSync(join(ROOT, path))
    // защита привязана к недоставляемому компоненту
    const guards = read('registry/guards.json', dir)
    guards.guards.find((g: { id: string }) => g.id === 'commit-message').agents.claude.mod = 'pr-flow-opencode'
    writeFileSync(join(dir, 'registry/guards.json'), JSON.stringify(guards, null, 2))
    assert.equal(validate(dir).code, 1)
    writeFileSync(join(dir, 'registry/guards.json'), original('registry/guards.json'))
    // в манифесте Codex нет ссылки на хуки
    const manifestPath = join(dir, 'plugins/kit/.codex-plugin/plugin.json')
    assert.ok(existsSync(manifestPath), 'у kit нет манифеста, который должен объявлять хуки Codex')
    const manifest = read('plugins/kit/.codex-plugin/plugin.json', dir)
    delete manifest.hooks
    writeFileSync(manifestPath, JSON.stringify(manifest))
    const noLink = validate(dir)
    assert.equal(noLink.code, 1)
    assert.match(noLink.text, /нет декларации хука PR-flow/)
    writeFileSync(manifestPath, original('plugins/kit/.codex-plugin/plugin.json'))
    // ссылка есть, а внутри только пустые события (и пустые группы)
    writeFileSync(join(dir, 'plugins/kit/hooks/codex-hooks.json'), '{"hooks":{"UserPromptSubmit":[{}],"PreToolUse":[{"hooks":[]}]}}')
    assert.match(validate(dir).text, /нет декларации хука PR-flow/)
    writeFileSync(join(dir, 'plugins/kit/hooks/codex-hooks.json'), original('plugins/kit/hooks/codex-hooks.json'))
    // команда, лишь упоминающая файл, и изменённый matcher не считаются декларацией
    const hooksJson = JSON.parse(original('plugins/kit/hooks/codex-hooks.json').toString())
    hooksJson.hooks.UserPromptSubmit[0].hooks[0].command = 'echo hooks/codex.mts'
    writeFileSync(join(dir, 'plugins/kit/hooks/codex-hooks.json'), JSON.stringify(hooksJson))
    assert.match(validate(dir).text, /нет декларации хука PR-flow/)
    const other = JSON.parse(original('plugins/kit/hooks/codex-hooks.json').toString())
    other.hooks.PreToolUse[0].matcher = '^Edit$'
    writeFileSync(join(dir, 'plugins/kit/hooks/codex-hooks.json'), JSON.stringify(other))
    assert.match(validate(dir).text, /нет декларации хука PR-flow/)
    writeFileSync(join(dir, 'plugins/kit/hooks/codex-hooks.json'), original('plugins/kit/hooks/codex-hooks.json'))
    // декларация верна, но файла хука нет
    rmSync(join(dir, 'plugins/kit/hooks/codex.mts'))
    assert.match(validate(dir).text, /нет декларации хука PR-flow/)
    writeFileSync(join(dir, 'plugins/kit/hooks/codex.mts'), original('plugins/kit/hooks/codex.mts'))
    // Claude Code: пустой список модулей
    writeFileSync(join(dir, 'plugins/kit/hooks/hooks.json'), '{"modules":[]}')
    assert.match(validate(dir).text, /нет декларации хука PR-flow/)
  })

  test('U12: pr-flow не входит в плагины Claude Code и Codex, BASE_PLUGINS и установщик очищены', () => {
    assert.equal(projectBasePlugins(entries()).some((name: string) => name.startsWith('pr-flow')), false)
    const names = (path: string) => read(path).plugins.map((p: { name: string }) => p.name)
    assert.equal(names('.claude-plugin/marketplace.json').some((n: string) => n.startsWith('pr-flow')), false)
    assert.equal(names('.agents/plugins/marketplace.json').some((n: string) => n.startsWith('pr-flow')), false)
    assert.match(readFileSync(join(ROOT, 'setup.sh'), 'utf8'), /^BASE_PLUGINS=\(kit quick-actions\)$/m)
    assert.doesNotMatch(readFileSync(join(ROOT, 'mods/install-codex-plugins.sh'), 'utf8'), /pr-flow/)
  })

  test('U6: навык pr-flow учтён в инвентаризации реестра', t => {
    assert.ok(entries().some(item => item.id === 'pr-flow' && item.kind === 'skill' && item.source === './plugins/kit/skills/pr-flow'))
    assert.equal(validate(ROOT).code, 0)
    const dir = sandbox(t)
    const registry = read('registry/components.json', dir)
    registry.components = registry.components.filter((c: RegistryEntry) => !(c.id === 'pr-flow' && c.kind === 'skill'))
    writeFileSync(join(dir, 'registry/components.json'), JSON.stringify(registry, null, 2))
    const missing = validate(dir)
    assert.equal(missing.code, 1)
    assert.match(missing.text, /pr-flow/)
  })
})
