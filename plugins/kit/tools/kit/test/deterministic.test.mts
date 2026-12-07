import assert from 'node:assert/strict'
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { CC, makeRepo, readJson, write } from './fixtures.mts'
import { validate } from '../src/validate.mts'
import type { Finding } from '../src/types.mts'

// Карточка U54: слепок = ПУТИ + СОДЕРЖИМОЕ. Каталоги входят собственным элементом (`rel/`),
// иначе регрессия «валидатор снёс/создал пустой каталог» не видна в слепке.
const snapshot = (dir: string, base = dir): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .flatMap(d => {
      const abs = join(dir, d.name)
      const rel = abs.slice(base.length + 1)
      return d.isDirectory() ? [`${rel}/`, ...snapshot(abs, base)] : [`${rel}:${readFileSync(abs, 'utf8')}`]
    })
    .sort()

const sig = (f: Finding): [string, string | null, string | null, string | null] =>
  [f.check, f.channel ?? null, f.expected ?? null, f.actual ?? null]

test('U53 три входа — точная последовательность находок; повторы побайтово равны', () => {
  // (а) паритет
  const parity = makeRepo()
  // (б) дрейф канала: убрать 'kit' из CC plugins[]
  const ccDrift = makeRepo(r => write(r, CC, JSON.stringify({ ...readJson(r, CC), plugins: readJson(r, CC).plugins.filter((p: any) => p.name !== 'kit') })))
  // (в) дрейф setup+fs: удалить mods/pr-flow (fs-paths) и BASE_PLUGINS=(kit) (2 × parity-setup)
  const setupFs = makeRepo(r => { rmSync(join(r, 'mods/pr-flow'), { recursive: true }); write(r, 'setup.sh', '#!/usr/bin/env bash\nBASE_PLUGINS=(kit)\n') })
  const cases: Array<[string, [string, string | null, string | null, string | null][]]> = [
    [parity, []],
    [ccDrift, [['parity-claude', 'claude', 'kit', null]]],
    [setupFs, [
      ['fs-paths', null, null, './mods/pr-flow'],
      ['parity-setup', null, 'quick-actions', null],
      ['parity-setup', null, 'pr-flow', null],
      ['parity-setup', null, null, null], // C2: в этом setup.sh нет вызова `kit install`
    ]],
  ]
  for (const [root, expected] of cases) {
    const once = JSON.stringify(validate(root))
    const twice = JSON.stringify(validate(root))
    assert.equal(once, twice, `повтор на том же входе дал иной отчёт: ${root}`)
    const r = validate(root)
    assert.deepEqual(r.findings.map(sig), expected, `последовательность находок разошлась: ${JSON.stringify(r.findings.map(sig))}`)
    if (root === parity) assert.equal(r.ok, true, `на паритете ok !== true: ${once}`)
  }
})

test('U54 прогон на дрейфующем дереве не изменяет его', () => {
  const root = makeRepo(r => write(r, CC, JSON.stringify({ name: 'ai-dev-kit', plugins: [] }))) // канал пуст — сильный дрейф
  const before = snapshot(root)
  const r = validate(root)
  assert.ok(r.findings.some(f => f.check === 'parity-claude'), 'дрейф не найден — нечего и «чинить»')
  assert.deepEqual(snapshot(root), before, 'валидатор изменил проверяемое дерево')
})
