import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEPS, REPO_ROOT, REG, baseEntries, makeRepo, readJson, write, writeRegistry } from './fixtures.mts'
import { validate } from '../src/validate.mts'
import { expectDrift, expectParity } from './support.mts'

const BASE_OK = '#!/usr/bin/env bash\nBASE_PLUGINS=(kit quick-actions pr-flow)\nnode "$SUBMODULE_PATH/plugins/kit/tools/kit/cli/main.mts" install --bootstrap --agents claude\n'
const DEPS_OK = [
  { plugin: 'superpowers', marketplace: 'superpowers-marketplace', repo: 'obra/superpowers-marketplace' },
  { plugin: 'plannotator', marketplace: 'plannotator', repo: 'backnotprop/plannotator' },
]
const depFinding = (r: ReturnType<typeof validate>) => {
  const finding = r.findings.find(x => x.check === 'parity-dependencies')
  assert.ok(finding)
  return finding
}

test('U44 забытый компонент в BASE_PLUGINS', () => {
  const root = makeRepo(r => write(r, 'setup.sh', '#!/usr/bin/env bash\nBASE_PLUGINS=(kit pr-flow)\n'))
  expectDrift(validate(root), 'parity-setup', undefined, /quick-actions/)
  write(root, 'setup.sh', BASE_OK)
  expectParity(validate(root))
})

test('U45 BASE_PLUGINS содержит компонент с delivery.claude=false', () => {
  const root = makeRepo(r => {
    const doc = readJson(r, REG)
    write(r, REG, JSON.stringify({ ...doc, components: [...doc.components, { id: 'no-claude', kind: 'mod', source: './mods/no-claude', delivery: { claude: false } }] }))
    write(r, 'setup.sh', BASE_OK.replace('pr-flow)', 'pr-flow no-claude)'))
  })
  expectDrift(validate(root), 'parity-setup', undefined, /no-claude/)
  // контроль: восстанавливаем и список, и реестр (запись no-claude без каталога ломала бы fs-paths)
  write(root, 'setup.sh', BASE_OK)
  writeRegistry(root, baseEntries())
  expectParity(validate(root))
})

test('U46 BASE_PLUGINS содержит external-plugin', () => {
  const root = makeRepo(r => write(r, 'setup.sh', BASE_OK.replace('pr-flow)', 'pr-flow angular-best-practices)')))
  expectDrift(validate(root), 'parity-setup', undefined, /angular-best-practices/)
  write(root, 'setup.sh', BASE_OK)
  expectParity(validate(root))
})

test('U47 внешний инструмент без пары в plugins.json', () => {
  const root = makeRepo(r => write(r, DEPS, JSON.stringify([DEPS_OK[0]])))
  expectDrift(validate(root), 'parity-dependencies', undefined, /plannotator/)
  write(root, DEPS, JSON.stringify(DEPS_OK))
  expectParity(validate(root))
})

test('U48 лишняя пара в plugins.json', () => {
  const ghost = { plugin: 'ghost-tool', marketplace: 'ghost', repo: 'ghost/ghost' }
  const root = makeRepo(r => write(r, DEPS, JSON.stringify([...DEPS_OK, ghost])))
  expectDrift(validate(root), 'parity-dependencies', undefined, /ghost-tool/)
  write(root, DEPS, JSON.stringify(DEPS_OK))
  expectParity(validate(root))
})

test('U49 отличающийся marketplace при равных plugin/repo', () => {
  const root = makeRepo(r => write(r, DEPS, JSON.stringify([{ ...DEPS_OK[0], marketplace: 'wrong-marketplace' }, DEPS_OK[1]])))
  const r = validate(root)
  expectDrift(r, 'parity-dependencies', undefined, /поле marketplace расходится/)
  const f = depFinding(r)
  assert.equal(f.expected, 'superpowers-marketplace', `нет точного expected: ${JSON.stringify(f)}`)
  assert.equal(f.actual, 'wrong-marketplace', `нет точного actual: ${JSON.stringify(f)}`)
  write(root, DEPS, JSON.stringify(DEPS_OK))
  expectParity(validate(root))
})

test('U50 отличающийся repo в паре', () => {
  const root = makeRepo(r => write(r, DEPS, JSON.stringify([{ ...DEPS_OK[0], repo: 'someone-else/superpowers' }, DEPS_OK[1]])))
  const r = validate(root)
  expectDrift(r, 'parity-dependencies', undefined, /поле repo расходится/)
  const f = depFinding(r)
  assert.equal(f.expected, 'obra/superpowers-marketplace', `нет точного expected: ${JSON.stringify(f)}`)
  assert.equal(f.actual, 'someone-else/superpowers', `нет точного actual: ${JSON.stringify(f)}`)
  write(root, DEPS, JSON.stringify(DEPS_OK))
  expectParity(validate(root))
})

const INSTALL_LINE = 'node "$SUBMODULE_PATH/plugins/kit/tools/kit/cli/main.mts" install --bootstrap --agents claude\n'

const NO_INSTALL = '#!/usr/bin/env bash\nBASE_PLUGINS=(kit quick-actions pr-flow)\n'

test('C2-U16 актуальный setup.sh проходит гейт; без install — находка parity-setup (код 1)', () => {
  expectParity(validate(REPO_ROOT)) // real repo → 0 (setup.sh даёт install-вызов)
  const root = makeRepo(r => write(r, 'setup.sh', NO_INSTALL))
  assert.equal(validate(root).code, 1)
  expectDrift(validate(root), 'parity-setup', undefined, /kit install|main\.mts/)
  write(root, 'setup.sh', NO_INSTALL + INSTALL_LINE)
  expectParity(validate(root))
})
