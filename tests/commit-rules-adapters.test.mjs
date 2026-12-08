import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { guard } from '../mods/pr-flow-opencode/hooks.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const COMMAND = 'git commit -m "x Co-Authored-By: a"'
const repo = mkdtempSync(join(tmpdir(), 'commit-rules-'))
execFileSync('git', ['init', '-q', '-b', 'feature', repo])
after(() => rmSync(repo, { recursive: true, force: true }))

const run = (script, event) => execFileSync(process.execPath, [join(root, script)], { input: JSON.stringify(event), encoding: 'utf8' })

test('U18 OpenCode отклоняет коммит с подписью', async () => {
  await assert.rejects(guard({ tool: 'shell', input: { command: COMMAND } }, repo), /Co-Authored-By/)
})

test('U18 Codex отклоняет коммит с подписью', () => {
  const out = JSON.parse(run('plugins/pr-flow-codex/hooks/codex.mts', { hook_event_name: 'PreToolUse', cwd: repo, tool_input: { command: COMMAND } }))
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny')
})

test('U23 старый хук-заглушка ничего не блокирует и не печатает', () => {
  assert.equal(run('rules/hooks/enforce-commit-rules.js', { tool_name: 'Bash', tool_input: { command: COMMAND } }), '')
})
