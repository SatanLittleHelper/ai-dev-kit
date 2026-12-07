import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { installProject, writeRegistry } from './install-support.mts'
import { fakeRunner } from './doctor-support.mts'

const allFiles = (root: string) => readdirSync(root, { recursive: true, encoding: 'utf8' }).map(String).flatMap(p => { try { return [p, readFileSync(join(root, p)).toString()] } catch { return [] } })

test('U7 status при битом реестре — код 2 с читаемой причиной (не stack trace)', () => {
  const root = installProject({ '.claude/dev-conventions.json': '{"kit":{"agents":["claude"]}}' })
  writeRegistry(join(root, '.claude/ai-dev-kit'), [])
  writeFileSync(join(root, '.claude/ai-dev-kit/registry/components.json'), '{битый')
  const r = dispatch(['status'], root, fakeRunner(root))
  assert.equal(r.code, 2)
  assert.ok(!/at .*\.mts/.test(r.stdout + r.stderr), 'без стек-трейса')
  assert.match(r.stdout + r.stderr, /registry\/components\.json|JSON/)
})

test('U17 status ничего не меняет', () => {
  const root = installProject({ '.claude/dev-conventions.json': '{"kit":{"agents":["claude"]}}' })
  const before = allFiles(root)
  const r = dispatch(['status', '--agents', 'claude'], root, fakeRunner(root))
  assert.ok(r.code === 0 || r.code === 1, `код ${r.code}: ${r.stderr || r.stdout.slice(0, 200)}`)
  assert.deepEqual(allFiles(root), before, 'read-only обязан не писать')
})

test('U18 written-слой status совпадает с written-проверками doctor (общий источник)', () => {
  const root = installProject({ '.claude/dev-conventions.json': '{"kit":{"agents":["claude","codex","opencode"]}}' })
  const st = JSON.parse(dispatch(['status', '--agents', 'claude,codex,opencode'], root, fakeRunner(root)).stdout)
  const doc = JSON.parse(dispatch(['doctor', '--agents', 'claude,codex,opencode'], root, fakeRunner(root)).stdout)
  const writtenDoc = new Map(doc.checks.filter((c: any) => c.layer === 'written').map((c: any) => [c.id, c]))
  for (const row of st.components.filter((c: any) => c.layer === 'written')) {
    const d = writtenDoc.get(row.id); assert.ok(d, `нет парной written-проверки doctor для ${row.id}`)
    assert.equal(row.status, d.status, `статус разошёлся: ${row.id}`)
  }
  assert.ok(st.components.every((c: any) => !('fix' in c)), 'у status нет поля fix')
})
