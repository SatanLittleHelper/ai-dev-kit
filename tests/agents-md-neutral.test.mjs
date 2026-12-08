import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createCodexAdapter } from '../plugins/kit/tools/kit/src/adapters/codex.mts'
import { createOpenCodeAdapter } from '../plugins/kit/tools/kit/src/adapters/opencode.mts'
import { loadRegistry } from './load-registry.mjs'

const entries = loadRegistry()
const rules = [...entries.find(entry => entry.id === 'rule:RULES').imports, 'codex.md']
const existing = Object.fromEntries(rules.map(rel => [`.claude/ai-dev-kit/rules/${rel}`, readFileSync(new URL(`../rules/${rel}`, import.meta.url), 'utf8')]))
const agentsMd = adapter => adapter.project(entries, existing).find(artifact => artifact.path === 'AGENTS.md').content

test('U29 блок AGENTS.md один для Codex и OpenCode и не объявлен только для Codex', () => {
  const codex = agentsMd(createCodexAdapter())
  assert.equal(codex, agentsMd(createOpenCodeAdapter()))
  assert.doesNotMatch(codex, /только в Codex|^# Правила для Codex$/m)
})
