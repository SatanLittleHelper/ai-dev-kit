import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AG, ANGULAR, NESTJS, baseEntries, makeRepo, readJson, write } from './fixtures.mts'
import { projectCodexMarketplace } from '../src/project.mts'
import { validate } from '../src/validate.mts'
import { expectDrift, expectParity } from './support.mts'

const patchCodex = (root: string, fn: (plugins: any[]) => any[]) => {
  const doc = readJson(root, AG)
  doc.plugins = fn(doc.plugins)
  write(root, AG, JSON.stringify(doc))
}
const restoreAngular = (root: string) => patchCodex(root, ps => ps.map((p: any) => p.name === 'angular-best-practices' ? { name: p.name, source: { source: 'url', ...ANGULAR } } : p))

test('U51 проекция Codex: оверрайд source, исключение codex=false, состав классов', () => {
  assert.deepEqual(projectCodexMarketplace(baseEntries()), [
    { name: 'kit', source: './plugins/kit' },
    { name: 'pr-flow', source: './plugins/pr-flow-codex' },
    { name: 'angular-best-practices', source: { ...ANGULAR } },
    { name: 'nestjs-best-practices', source: { ...NESTJS } },
  ]) // quick-actions исключён (codex=false); skill/tool/rule/external-tool не участвуют
})

test('U8 исключённый codex=false просочился в манифест', () => {
  const root = makeRepo(r => patchCodex(r, ps => [...ps, { name: 'quick-actions', source: './mods/quick-actions' }]))
  expectDrift(validate(root), 'parity-codex', 'codex', /quick-actions/)
  patchCodex(root, ps => ps.filter((p: any) => p.name !== 'quick-actions'))
  expectParity(validate(root))
})

test('U9 недостающая запись Codex-манифеста', () => {
  const root = makeRepo(r => patchCodex(r, ps => ps.filter((p: any) => p.name !== 'kit')))
  const r = validate(root)
  expectDrift(r, 'parity-codex', 'codex', /«kit»/)
  assert.equal(r.findings.find(x => x.check === 'parity-codex')?.expected, 'kit', 'у недостающей записи expected — не строка имени')
  patchCodex(root, ps => [{ name: 'kit', source: './plugins/kit' }, ...ps])
  expectParity(validate(root))
})

test('U10 оверрайд пути pr-flow не применён (точные expected/actual)', () => {
  const root = makeRepo(r => patchCodex(r, ps => ps.map((p: any) => p.name === 'pr-flow' ? { ...p, source: './mods/pr-flow' } : p)))
  const r = validate(root)
  expectDrift(r, 'parity-codex', 'codex', /pr-flow/)
  const f = r.findings.find(x => x.check === 'parity-codex')
  assert.ok(f)
  assert.ok(f.expected?.includes('pr-flow-codex') && f.actual?.includes('./mods/pr-flow'), `нет точных путей: ${JSON.stringify(f)}`)
  patchCodex(root, ps => ps.map((p: any) => p.name === 'pr-flow' ? { name: p.name, source: './plugins/pr-flow-codex' } : p))
  expectParity(validate(root))
})

test('U11 невалидный url внешнего плагина при согласованном sha', () => {
  const root = makeRepo(r => patchCodex(r, ps => ps.map((p: any) => p.name === 'angular-best-practices' ? { name: p.name, source: { source: 'url', url: 'git@github.com:alfredoperez/angular-best-practices.git', sha: ANGULAR.sha } } : p)))
  expectDrift(validate(root), 'parity-codex', 'codex', /url не проходит формат/)
  restoreAngular(root)
  expectParity(validate(root))

  const driftedSha = 'f'.repeat(40)
  patchCodex(root, ps => [
    ...ps.map(p => p.name === 'angular-best-practices' ? { ...p, source: { ...p.source, sha: driftedSha } } : p),
    { name: 'angular-best-practices', source: { ...ANGULAR, source: 'github' } },
    { name: 'angular-best-practices', source: { ...ANGULAR, source: 'url', url: 'git@github.com:foo/bar.git' } },
  ])
  const findings = validate(root).findings.filter(f => f.check === 'parity-codex')
  assert.equal(findings.length, 4)
  for (const reason of [/неподдерживаемый тип source/, /url не проходит формат/, /дублируется/]) {
    assert.ok(findings.some(f => reason.test(f.message)), JSON.stringify(findings))
  }
  const sha = findings.find(f => f.message.includes('source.sha'))
  assert.equal(sha?.expected, ANGULAR.sha)
  assert.equal(sha?.actual, driftedSha)
  patchCodex(root, ps => ps.slice(0, -2))
  restoreAngular(root)
  expectParity(validate(root))
})

test('U12 короткий sha — форматная находка, одиночная в секции', () => {
  const root = makeRepo(r => patchCodex(r, ps => ps.map((p: any) => p.name === 'angular-best-practices' ? { name: p.name, source: { source: 'url', url: ANGULAR.url, sha: 'a'.repeat(39) } } : p)))
  const r = validate(root)
  expectDrift(r, 'parity-codex', 'codex', /не полный 40-символьный hex/)
  assert.equal(r.findings.filter(x => x.check === 'parity-codex').length, 1, `ожидалась одна находка Codex: ${JSON.stringify(r.findings)}`)
  restoreAngular(root)
  expectParity(validate(root))
})

test('U13 github-тип source — находка неподдерживаемого типа, НЕ mismatch', () => {
  const root = makeRepo(r => patchCodex(r, ps => ps.map((p: any) => p.name === 'nestjs-best-practices' ? { name: p.name, source: { source: 'github', url: NESTJS.url, sha: NESTJS.sha } } : p)))
  const r = validate(root)
  expectDrift(r, 'parity-codex', 'codex', /неподдерживаемый тип source/)
  assert.equal(r.findings.filter(x => x.check === 'parity-codex').length, 1, `форменная находка должна быть одиночной: ${JSON.stringify(r.findings)}`)
  assert.ok(!r.findings.some(f => f.message.includes('расходится')), 'github-тип не должен превращаться в mismatch url/sha (форменная находка одиночная, подполя не сверяются)')
  patchCodex(root, ps => ps.map((p: any) => p.name === 'nestjs-best-practices' ? { name: p.name, source: { source: 'url', ...NESTJS } } : p))
  expectParity(validate(root))
})
