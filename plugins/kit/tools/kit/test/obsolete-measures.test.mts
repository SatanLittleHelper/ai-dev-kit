import assert from 'node:assert/strict'
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { ROOT, run, sandbox } from './sandbox.mts'

test('U24: pre-commit и его тест удалены', () => {
  assert.equal(existsSync(join(ROOT, '.githooks/pre-commit')), false)
  assert.equal(existsSync(join(ROOT, 'plugins/kit/tools/kit/test/pre-commit-hook.test.mts')), false)
})

test('I8: тест из обязательной проверки PR падает при изменении только шаблона и проходит после регенерации', t => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/test.yml'), 'utf8')
  const patterns = [...workflow.matchAll(/^\s+'([^']+\.test\.[a-z]+)'\s*$/gm)].map(match => match[1])
  const required = patterns.flatMap(pattern => globSync(pattern, { cwd: ROOT }))
  const guard = 'plugins/kit/tools/kit/test/generate.test.mts'
  assert.ok(required.includes(guard), 'generate.test.mts не входит в маску обязательной проверки PR')
  const dir = sandbox(t)
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const ci = () => spawnSync(process.execPath, ['--test', guard], { cwd: dir, env, encoding: 'utf8' })
  const baseline = ci()
  assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr)
  const template = join(dir, 'plugins/kit/tools/pr-flow/src/instructions.ts')
  const before = readFileSync(template, 'utf8')
  const after = before.replace('При ненулевом статусе', 'При ненулевом коде')
  assert.notEqual(after, before, 'шаблон не изменился')
  writeFileSync(template, after)
  const drift = ci()
  assert.equal(drift.status, 1, drift.stdout + drift.stderr)
  assert.match(drift.stdout + drift.stderr, /plugins\/kit\/skills\/pr-flow\/SKILL\.md/)
  assert.equal(run(dir, 'generate').status, 0)
  assert.equal(ci().status, 0)
})
