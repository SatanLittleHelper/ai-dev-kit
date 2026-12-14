import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { run, sandbox } from './sandbox.mts'

test('U5: изменение шаблона без регенерации SKILL.md ловится generate --check по новой цели', t => {
  const dir = sandbox(t)
  const baseline = run(dir, 'generate', '--check')
  assert.equal(baseline.status, 0, baseline.stderr + baseline.stdout)
  const template = join(dir, 'plugins/kit/tools/pr-flow/src/instructions.ts')
  const before = readFileSync(template, 'utf8')
  const after = before.replace('При ненулевом статусе', 'При ненулевом коде')
  assert.notEqual(after, before, 'во фрагменте шаблона нет проверяемой фразы')
  writeFileSync(template, after)
  const drift = run(dir, 'generate', '--check')
  assert.equal(drift.status, 1)
  assert.match(drift.stdout + drift.stderr, /plugins\/kit\/skills\/pr-flow\/SKILL\.md/)
  assert.equal(run(dir, 'generate').status, 0)
  assert.equal(run(dir, 'generate', '--check').status, 0)
})
