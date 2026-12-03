import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs, slugify, stateDirFor, SidecarError } from '../src/common.mts'
import { tmp } from './helpers.mts'

test('parseArgs: ключи через =, пробелом, булевы; позиционные', () => {
  const r = parseArgs(['doc.md', '--max=3', '--focus', 'text here', '--background'])
  assert.deepEqual(r.positional, ['doc.md'])
  assert.equal(r.flags.max, '3'); assert.equal(r.flags.focus, 'text here'); assert.equal(r.flags.background, true)
})

test('slugify: кириллица и длина', () => {
  assert.equal(slugify('docs/2026-12-03-Мой-План.md', 'doc'), '2026-12-03')
  assert.match(slugify('привет.md', 'doc'), /^[a-z0-9-]*$/)
})

test('stateDirFor: коллизия слага дополняется хэшем и зависит от pathKey', () => {
  const cwd = tmp(); const root = join(cwd, '.doc-review')
  const a = stateDirFor({ abs: join(cwd, 'a-plan.md'), rel: 'a-plan.md', cwd }, '.doc-review', 'doc_path')
  mkdirSync(a.dir, { recursive: true })
  writeFileSync(join(a.dir, 'state.json'), JSON.stringify({ doc_path: 'a-plan.md' }))
  assert.equal(a.slug, 'a-plan')
  const b = stateDirFor({ abs: join(cwd, 'b/a-plan.md'), rel: 'b/a-plan.md', cwd }, '.doc-review', 'doc_path')
  assert.match(b.slug, /^a-plan-[0-9a-f]{6}$/)
})

test('SidecarError несёт exitCode и hint', () => {
  const e = new SidecarError('boom', { exitCode: 2, hint: 'do x' })
  assert.equal(e.exitCode, 2); assert.equal(e.hint, 'do x')
})
