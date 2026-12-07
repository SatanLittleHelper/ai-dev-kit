import { rmSync } from 'node:fs'
import { test } from 'node:test'
import { validate } from '../src/validate.mts'
import { baseEntries, makeRepo, write, writeRegistry } from './fixtures.mts'
import { expectDrift, expectParity } from './support.mts'

test('registry validate обнаруживает дрейф импортов правил и принимает восстановленный блок', t => {
  const root = makeRepo()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeRegistry(root, [...baseEntries(), {
    id: 'rule:RULES', kind: 'rule', source: './rules/RULES.md', imports: ['core.md'],
  }])
  const rules = '<!-- kit:imports:start -->\n@core.md\n<!-- kit:imports:end -->\n'
  write(root, 'rules/RULES.md', rules.replace('@core.md', '@other.md'))
  expectDrift(validate(root), 'parity-rules', undefined, /rules\/RULES\.md/)
  write(root, 'rules/RULES.md', rules)
  expectParity(validate(root))
})
