import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ROOT } from './sandbox.mts'

const FILES = ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json', 'opencode.jsonc', 'setup.sh',
  'mods/install-mods.sh', 'mods/install-codex-plugins.sh', 'plugins/kit/hooks/hooks.json', 'plugins/kit/hooks/codex-hooks.json',
  'plugins/kit/.codex-plugin/plugin.json', 'plugins/kit/hooks/register.ts', 'plugins/kit/hooks/codex.mts', 'registry/components.json', 'registry/guards.json']

test('U25: исполняемые настройки доставки не ссылаются на старые пути и ключ', () => {
  for (const file of FILES) {
    const path = join(ROOT, file)
    assert.ok(existsSync(path), `нет настройки доставки ${file}`)
    const text = readFileSync(path, 'utf8')
    assert.doesNotMatch(text, /mods\/pr-flow\//, `${file}: mods/pr-flow/`)
    assert.doesNotMatch(text, /plugins\/pr-flow-codex/, `${file}: plugins/pr-flow-codex`)
    assert.doesNotMatch(text, /pr-flow@ai-dev-kit/, `${file}: pr-flow@ai-dev-kit`)
  }
})
