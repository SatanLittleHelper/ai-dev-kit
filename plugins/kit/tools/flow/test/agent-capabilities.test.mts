import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
const capabilities = async () => {
  const path = new URL('../src/agent-capabilities.mts', import.meta.url)
  assert.ok(existsSync(path), 'таблица возможностей должна существовать')
  return (await import('../src/agent-capabilities.mts')).AGENT_CAPABILITIES
}

const ADAPTERS = fileURLToPath(new URL('../../kit/src/adapters/', import.meta.url))

// Файлы адаптеров, не описывающие агента.
const SUPPORT_FILES = ['shared', 'agents-md']

test('U10: у записей codex и opencode есть проверенная версия и ограничение вложенности либо причина', async () => {
  const AGENT_CAPABILITIES = await capabilities()
  for (const agent of ['codex', 'opencode']) {
    const entry = AGENT_CAPABILITIES[agent]
    assert.ok(entry, agent)
    assert.ok(entry.verifiedVersion?.trim(), `${agent}: версия`)
    if (entry.supported) assert.match(entry.nesting, /текстовый запрет/, `${agent}: ограничение вложенности`)
    else assert.ok(entry.reason.trim(), `${agent}: причина`)
  }
})

test('U40: множество агентов таблицы совпадает с множеством адаптеров кита', async () => {
  const AGENT_CAPABILITIES = await capabilities()
  const adapters = readdirSync(ADAPTERS)
    .filter(file => file.endsWith('.mts'))
    .map(file => file.replace(/\.mts$/, ''))
    .filter(name => !SUPPORT_FILES.includes(name))

  assert.deepEqual(Object.keys(AGENT_CAPABILITIES).sort(), adapters.sort())
})
