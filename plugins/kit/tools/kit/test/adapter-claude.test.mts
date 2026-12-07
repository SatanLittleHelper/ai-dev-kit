import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { projectArtifacts } from '../src/adapter.mts'
import { createClaudeAdapter } from '../src/adapters/claude.mts'
import { CLAUDE_FILES as FILES, entries, expected, installClaude, KIT, makeProject, snapshot } from './adapter-support.mts'
import { REPO_ROOT } from './fixtures.mts'

const adapter = createClaudeAdapter({ stackPlugins: ['nestjs-best-practices'] })

// Шаг CLAUDE.md берётся из самого setup.sh, чтобы изменение скрипта было замечено.
function wireClaudeMd(root: string): void {
  const setup = readFileSync(join(REPO_ROOT, 'setup.sh'), 'utf8')
  const step = setup.slice(setup.indexOf('# 3. CLAUDE.md wiring'), setup.indexOf('# 3b.'))
  const script = `set -euo pipefail\nlog() { :; }\nIMPORT_LINE="@${KIT}/rules/RULES.md"\n${step}`
  const result = spawnSync('bash', ['-c', script], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
}

function assertParity(seed: Record<string, string>): Record<string, string> {
  const root = makeProject(seed)
  const before = snapshot(root, FILES)
  const want = expected(before, projectArtifacts(adapter, entries(), before))
  wireClaudeMd(root)
  installClaude(root, 'nestjs-best-practices')
  const actual = snapshot(root, FILES)
  assert.deepEqual(want, actual)
  return actual
}

test('I1 пустой проект: адаптер повторяет установщики Claude Code', () => {
  assertParity({})
})

test('I2 свои настройки и отключения сохраняются, устаревший ключ удаляется', () => {
  const files = assertParity({
    'CLAUDE.md': '# мой проект\n',
    '.claude/settings.json': JSON.stringify({
      model: 'opus',
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] },
      extraKnownMarketplaces: { 'ai-dev-kit': { source: { source: 'github', repo: 'me/fork' }, autoUpdate: false } },
      enabledPlugins: { 'quick-actions@ai-dev-kit': false, 'ai-dev-kit@ai-dev-kit': true },
    }),
  })
  const settings = JSON.parse(files['.claude/settings.json'])
  assert.equal(settings.model, 'opus')
  assert.equal(settings.enabledPlugins['quick-actions@ai-dev-kit'], false)
  assert.equal(settings.extraKnownMarketplaces['ai-dev-kit'].autoUpdate, false)
  assert.equal('ai-dev-kit@ai-dev-kit' in settings.enabledPlugins, false)
})

test('U4 мод с delivery.claude = false не включается', () => {
  const extra = { id: 'hidden-mod', kind: 'mod', source: './mods/hidden-mod', delivery: { claude: false } }
  const artifacts = projectArtifacts(createClaudeAdapter(), [...entries(), extra], {})
  const settingsFile = artifacts.find(a => a.path === '.claude/settings.json')
  assert.ok(settingsFile, 'адаптер создаёт настройки Claude Code')
  const settings = JSON.parse(settingsFile.content)
  assert.equal('hidden-mod@ai-dev-kit' in settings.enabledPlugins, false)
})

test('U15 стековым плагином принимается только плагин из реестра', () => {
  for (const name of ['superpowers', 'tool:forgejo', 'нет-такого']) {
    const adapter = createClaudeAdapter({ stackPlugins: [name] })
    assert.throws(() => projectArtifacts(adapter, entries(), {}), /неизвестный плагин/, name)
  }
})

test('U6 битый settings.json даёт ошибку с путём и ни одного артефакта', () => {
  assert.throws(
    () => projectArtifacts(createClaudeAdapter(), entries(), { '.claude/settings.json': '{' }),
    /\.claude\/settings\.json/,
  )
})
