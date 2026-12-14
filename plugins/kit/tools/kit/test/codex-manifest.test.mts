import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ROOT } from './sandbox.mts'

const KIT = join(ROOT, 'plugins/kit')

test('U3: манифест Codex у kit объявляет навыки и хуки с рабочими командами', () => {
  const path = join(KIT, '.codex-plugin/plugin.json')
  assert.ok(existsSync(path), 'у kit нет манифеста Codex с декларацией хуков')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(manifest.name, 'kit')
  assert.equal(manifest.skills, './skills/')
  assert.equal(manifest.hooks, './hooks/codex-hooks.json')
  assert.ok(existsSync(join(KIT, 'skills/pr-flow/SKILL.md')))
  const hooks = JSON.parse(readFileSync(join(KIT, manifest.hooks), 'utf8')).hooks
  assert.deepEqual(Object.keys(hooks).sort(), ['PreToolUse', 'UserPromptSubmit'])
  for (const groups of Object.values(hooks) as { hooks: { type: string; command: string }[] }[]) {
    const commands = groups.flatMap(group => group.hooks.map(hook => hook.command))
    assert.ok(commands.some(command => /\$\{PLUGIN_ROOT\}\/hooks\/codex\.mts/.test(command)))
  }
  assert.ok(existsSync(join(KIT, 'hooks/codex.mts')))
})
