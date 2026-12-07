import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { dispatch } from '../cli/run.mts'

const root = fileURLToPath(new URL('../../../../../', import.meta.url))
const artifacts = [
  '.claude-plugin/marketplace.json',
  '.agents/plugins/marketplace.json',
  'opencode.jsonc',
  'rules/RULES.md',
  'setup.sh',
]

test('generate --check сверяет все генерируемые участки репозитория', () => {
  const result = dispatch(['generate', '--check'], root)
  assert.equal(result.code, 0, result.stdout + result.stderr)
})

test('generate исправляет дрейф, сохраняет остальные настройки и идемпотентен', t => {
  const sandbox = mkdtempSync(join(tmpdir(), 'kit-generate-'))
  t.after(() => rmSync(sandbox, { recursive: true, force: true }))
  for (const file of [...artifacts, 'registry/components.json']) {
    mkdirSync(dirname(join(sandbox, file)), { recursive: true })
    cpSync(join(root, file), join(sandbox, file))
  }

  const config = join(sandbox, 'opencode.jsonc')
  const original = readFileSync(config, 'utf8')
  const custom = original.replace('"commands": {', '"model": "custom/model",\n  "commands": {')
  const drift = custom.replace('./plugins/kit/skills', './wrong')
  writeFileSync(config, drift)
  const manifest = join(sandbox, artifacts[0])
  writeFileSync(manifest, readFileSync(manifest, 'utf8') + '\n')
  const setup = join(sandbox, 'setup.sh')
  writeFileSync(setup, readFileSync(setup, 'utf8').replace('BASE_PLUGINS=(kit quick-actions pr-flow)', 'BASE_PLUGINS=(wrong)'))

  const check = dispatch(['generate', '--check'], sandbox)
  assert.equal(check.code, 1, check.stdout + check.stderr)
  assert.equal(JSON.parse(check.stdout).findings.length, 3)
  assert.equal(readFileSync(config, 'utf8'), drift)

  assert.equal(dispatch(['generate'], sandbox).code, 0)
  assert.equal(readFileSync(config, 'utf8'), custom)
  assert.deepEqual(readFileSync(setup), readFileSync(join(root, 'setup.sh')))
  assert.equal(statSync(setup).mode, statSync(join(root, 'setup.sh')).mode)
  assert.equal(dispatch(['generate', '--check'], sandbox).code, 0)

  const before = artifacts.map(file => statSync(join(sandbox, file)).ino)
  assert.equal(dispatch(['generate'], sandbox).code, 0)
  assert.deepEqual(artifacts.map(file => statSync(join(sandbox, file)).ino), before)
})
