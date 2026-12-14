import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ROOT } from './sandbox.mts'

test('U1: копий исходников ядра нет', () => {
  assert.equal(existsSync(join(ROOT, 'mods/pr-flow')), false)
  assert.equal(existsSync(join(ROOT, 'plugins/pr-flow-codex')), false)
  const own = join(ROOT, 'plugins/kit/tools')
  for (const base of ['mods', 'plugins']) {
    for (const entry of readdirSync(join(ROOT, base), { recursive: true, withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const path = join(entry.parentPath, entry.name)
      if (path.startsWith(own) || path.includes('node_modules')) continue
      for (const source of ['forgejo', 'shared', 'pr-flow/src', 'hooks/shared']) {
        if (path.endsWith(`/${source}`)) assert.fail(`копия ядра: ${path}`)
      }
    }
  }
})
