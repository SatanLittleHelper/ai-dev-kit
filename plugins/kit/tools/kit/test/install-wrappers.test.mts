import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installProject, journal, read, runWrapper } from './install-support.mts'

const SETTINGS = '.claude/settings.json'

test('I1 install-mods.sh kit ставит ровно kit с autoUpdate и extraKnownMarketplaces', () => {
  const root = installProject()
  const r = runWrapper(root, 'mods/install-mods.sh', 'kit')
  assert.equal(r.code, 0, r.stderr)
  const s = JSON.parse(read(root, SETTINGS))
  assert.equal(s.enabledPlugins['kit@ai-dev-kit'], true)
  assert.equal(s.extraKnownMarketplaces['ai-dev-kit'].autoUpdate, true)
  assert.deepEqual(journal(root, 'claude').filter(l => l.startsWith('plugin install')), ['plugin install kit@ai-dev-kit --scope project'])
})

test('I2 install-opencode.sh без флага добавляет кнопки, с --no-buttons — нет', () => {
  const withButtons = installProject()
  assert.equal(runWrapper(withButtons, 'mods/install-opencode.sh').code, 0)
  const cfgWith = JSON.parse(read(withButtons, 'opencode.jsonc'))
  assert.ok(cfgWith.plugins.some((p: string) => p.endsWith('quick-actions-opencode')), 'кнопки должны быть')
  assert.ok(cfgWith.skills.some((x: string) => x.endsWith('plugins/kit/skills')))
  const noButtons = installProject()
  assert.equal(runWrapper(noButtons, 'mods/install-opencode.sh', '--no-buttons').code, 0)
  const cfgNo = JSON.parse(read(noButtons, 'opencode.jsonc'))
  assert.ok(!cfgNo.plugins.some((p: string) => p.endsWith('quick-actions-opencode')), '--no-buttons обязан убрать кнопки')
  assert.ok(cfgNo.skills.some((x: string) => x.endsWith('plugins/kit/skills')), 'skills обязана остаться при --no-buttons')
})

test('I3 install-codex-plugins.sh kit пишет config.toml и вызывает codex', () => {
  const root = installProject()
  assert.equal(runWrapper(root, 'mods/install-codex-plugins.sh', 'kit').code, 0)
  const toml = read(root, '.codex/config.toml')
  assert.match(toml, /\[plugins\."kit@ai-dev-kit"\]\nenabled = true/)
  assert.match(toml, /\[plugins\."pr-flow@ai-dev-kit"\]\nenabled = true/) // coupling обёртки
  assert.ok(journal(root, 'codex').some(l => l.startsWith('plugin add kit@ai-dev-kit')))
})
