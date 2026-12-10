import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { projectClaudeSettings } from '../plugins/kit/tools/kit/src/adapters/claude.mts'
import { loadRegistry } from './load-registry.mjs'

const KIT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
const temp = []
after(() => temp.forEach(dir => rmSync(dir, { recursive: true, force: true })))

const old = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.claude/ai-dev-kit/rules/hooks/enforce-commit-rules.js"' }] }
const own = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node own.js' }] }
const settings = () => ({ hooks: { PreToolUse: [old, own] }, enabledPlugins: { 'pr-flow@ai-dev-kit': false } })
const commands = doc => doc.hooks.PreToolUse.flatMap(entry => entry.hooks.map(hook => hook.command))

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'guards-update-'))
  temp.push(dir)
  execFileSync('git', ['init', '-q', dir])
  mkdirSync(join(dir, '.claude'))
  symlinkSync(KIT, join(dir, '.claude', 'ai-dev-kit'))
  writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify(settings(), null, 2) + '\n')
  return dir
}

test('I2 установщик убирает старый хук коммита и не трогает чужое, I3 повторный запуск ничего не меняет', () => {
  const dir = project()
  const run = () => execFileSync('bash', [join(dir, '.claude/ai-dev-kit/rules/hooks/remove-commit-rules.sh')], { cwd: dir })
  const read = () => readFileSync(join(dir, '.claude', 'settings.json'), 'utf8')
  run()
  const first = read()
  assert.deepEqual(commands(JSON.parse(first)), ['node own.js'])
  assert.equal(JSON.parse(first).enabledPlugins['pr-flow@ai-dev-kit'], false)
  run()
  assert.equal(read(), first)
})

test('I2 адаптер Claude Code убирает старый хук и сохраняет отключение', () => {
  const [artifact] = projectClaudeSettings(loadRegistry(), { '.claude/settings.json': JSON.stringify(settings()) })
  const doc = JSON.parse(artifact.content)
  assert.ok(!commands(doc).some(command => command.includes('enforce-commit-rules')))
  assert.ok(commands(doc).includes('node own.js'))
  assert.equal(doc.enabledPlugins['pr-flow@ai-dev-kit'], false)
})

test('I2 opencode.jsonc получает плагин flow-guard, I3 повторный запуск не дублирует', () => {
  const file = join(project(), 'opencode.jsonc')
  const run = () => execFileSync(process.execPath, [join(KIT, 'mods/merge-opencode-config.js'), file])
  run()
  const first = readFileSync(file, 'utf8')
  assert.ok(JSON.parse(first).plugins.includes('./.claude/ai-dev-kit/mods/flow-guard-opencode'))
  run()
  assert.equal(readFileSync(file, 'utf8'), first)
})
