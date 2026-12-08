import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextPackage } from '../src/next.mts'
import { seedRules } from './rules-support.mts'
import { begin, expectPackage, tempRoot } from './support.mts'

const NOW = new Date(2026, 11, 8)

test('U27 указание про ожидание ревью получает только Codex', () => {
  const root = tempRoot()
  seedRules(root)
  begin(root)
  const text = (agent: string) => expectPackage(nextPackage({ root, now: NOW, agent })).package.instructions.join('\n')
  assert.match(text('codex'), /flow submit --agent codex.*60 секунд/s)
  assert.doesNotMatch(text('claude'), /--agent codex/)
  assert.doesNotMatch(text('opencode'), /--agent codex/)
})
