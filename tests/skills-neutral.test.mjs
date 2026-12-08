import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const skills = fileURLToPath(new URL('../plugins/kit/skills', import.meta.url))
const HOST_ONLY = /AskUserQuestion|run_in_background|\bMonitor\b|EnterPlanMode|ExitPlanMode|FOR CLAUDE CODE ONLY/
const LIMIT = 150

test('U26 скиллы не называют инструменты одного агента', () => {
  const found = readdirSync(skills, { recursive: true })
    .filter(path => path.endsWith('.md'))
    .flatMap(path => readFileSync(join(skills, path), 'utf8').split('\n')
      .flatMap((line, index) => HOST_ONLY.test(line) ? [`${path}:${index + 1}`] : []))
  assert.deepEqual(found, [])
})

test('U28 doc-review и sidecar-implement не длиннее лимита', () => {
  for (const name of ['doc-review', 'sidecar-implement']) {
    const lines = readFileSync(join(skills, name, 'SKILL.md'), 'utf8').trimEnd().split('\n').length
    assert.ok(lines <= LIMIT, `${name}: ${lines} строк`)
  }
})
