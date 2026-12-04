import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CC, makeRepo, readJson, write } from './fixtures.mts'
import { validate } from '../src/validate.mts'
import { expectDrift, expectParity } from './support.mts'

export const patchClaude = (root: string, fn: (plugins: any[]) => any[]) => {
  const doc = readJson(root, CC)
  doc.plugins = fn(doc.plugins)
  write(root, CC, JSON.stringify(doc))
}

test('U1 лишний плагин в CC-marketplace', () => {
  const root = makeRepo(r => patchClaude(r, ps => [...ps, { name: 'ghost', source: './mods/ghost' }]))
  const r = validate(root)
  expectDrift(r, 'parity-claude', 'claude', /ghost/)
  const f = r.findings.find(x => x.check === 'parity-claude')
  assert.ok(f)
  assert.ok(f.message.includes('ghost'), `в message нет субъекта ghost: ${JSON.stringify(f)}`)
  assert.equal(f.expected, 'kit, quick-actions, pr-flow, angular-best-practices, nestjs-best-practices', 'expected — не состав проекции')
  assert.equal(f.actual, 'kit, quick-actions, pr-flow, angular-best-practices, nestjs-best-practices, ghost', 'actual — не состав файла')
  patchClaude(root, ps => ps.filter((p: any) => p.name !== 'ghost'))
  expectParity(validate(root))
})

test('U2 недостающая запись CC-marketplace', () => {
  const root = makeRepo(r => patchClaude(r, ps => ps.filter((p: any) => p.name !== 'kit')))
  const r = validate(root)
  expectDrift(r, 'parity-claude', 'claude', /«kit»/)
  assert.equal(r.findings.find(x => x.check === 'parity-claude')?.expected, 'kit', 'у недостающей записи expected — не строка имени')
  patchClaude(root, ps => [{ name: 'kit', source: './plugins/kit', description: 'x' }, ...ps])
  expectParity(validate(root))
})

test('U3 отличающийся sha внешнего плагина', () => {
  const root = makeRepo(r => patchClaude(r, ps => ps.map((p: any) => p.name === 'angular-best-practices' ? { ...p, source: { ...p.source, sha: 'f'.repeat(40) } } : p)))
  const r = validate(root)
  expectDrift(r, 'parity-claude', 'claude', /source\.sha/)
  const f = r.findings.find(x => x.check === 'parity-claude')
  assert.ok(f)
  assert.ok(f.expected?.includes('a'.repeat(40)) && f.actual?.includes('f'.repeat(40)), `в expected/actual нет обоих sha: ${JSON.stringify(f)}`)
  patchClaude(root, ps => ps.map((p: any) => p.name === 'angular-best-practices' ? { ...p, source: { ...p.source, sha: 'a'.repeat(40) } } : p))
  expectParity(validate(root))
})

test('U4 claude-оверрайд strict потерян', () => {
  const root = makeRepo(r => patchClaude(r, ps => ps.map((p: any) => p.name === 'nestjs-best-practices' ? (({ strict, ...rest }) => rest)(p) : p)))
  expectDrift(validate(root), 'parity-claude', 'claude', /поле strict расходится/)
  patchClaude(root, ps => ps.map((p: any) => p.name === 'nestjs-best-practices' ? { ...p, strict: false } : p))
  expectParity(validate(root))
})

test('U5 claude-оверрайд skills потерян', () => {
  const root = makeRepo(r => patchClaude(r, ps => ps.map((p: any) => p.name === 'nestjs-best-practices' ? (({ skills, ...rest }) => rest)(p) : p)))
  expectDrift(validate(root), 'parity-claude', 'claude', /поле skills расходится/)
  patchClaude(root, ps => ps.map((p: any) => p.name === 'nestjs-best-practices' ? { ...p, skills: ['./skills/nestjs-best-practices'] } : p))
  expectParity(validate(root))
})

test('U6 отличающийся url внешнего плагина', () => {
  const root = makeRepo(r => patchClaude(r, ps => ps.map((p: any) => p.name === 'angular-best-practices' ? { ...p, source: { ...p.source, url: 'https://github.com/evil/angular.git' } } : p)))
  const r = validate(root)
  expectDrift(r, 'parity-claude', 'claude', /source\.url/)
  const f = r.findings.find(x => x.check === 'parity-claude')
  assert.ok(f)
  assert.ok(f.expected?.includes('alfredoperez') && f.actual?.includes('evil'), `в expected/actual нет обоих url: ${JSON.stringify(f)}`)
  patchClaude(root, ps => ps.map((p: any) => p.name === 'angular-best-practices' ? { ...p, source: { ...p.source, url: 'https://github.com/alfredoperez/angular-best-practices.git' } } : p))
  expectParity(validate(root))
})

test('U7 отличающийся description канала — не находка', () => {
  const root = makeRepo(r => patchClaude(r, ps => ps.map((p: any) => p.name === 'kit' ? { ...p, description: 'совсем другой текст (kit:roadmap)' } : p)))
  expectParity(validate(root))
  patchClaude(root, ps => ps.map(p => p.name === 'kit' ? { ...p, source: './mods/ghost' } : p))
  expectDrift(validate(root), 'parity-claude', 'claude', /поле source расходится/)
  patchClaude(root, ps => ps.map(p => p.name === 'kit' ? { ...p, source: './plugins/kit' } : p))
  expectParity(validate(root))
})
