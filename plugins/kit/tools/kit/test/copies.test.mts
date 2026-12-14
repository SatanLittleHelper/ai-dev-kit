import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { codexSkill } from '../../pr-flow/src/instructions.ts'
import { ROOT, run, sandbox } from './sandbox.mts'

const skill = 'plugins/kit/skills/pr-flow/SKILL.md'

test('сгенерированный навык kit совпадает с шаблоном, исполняемых копий нет', () => {
  const path = join(ROOT, skill)
  assert.ok(existsSync(path), 'генерация не доставляет SKILL.md внутри kit')
  assert.equal(readFileSync(path, 'utf8'), codexSkill())
  assert.equal(existsSync(join(ROOT, 'mods/pr-flow')), false)
  assert.equal(existsSync(join(ROOT, 'plugins/pr-flow-codex')), false)
})

test('generate --check называет лишний файл в каталоге единственной копии, generate удаляет файл', t => {
  const dir = sandbox(t)
  const extra = skill.replace('SKILL.md', 'extra.txt')
  assert.ok(existsSync(join(dir, skill)), 'нет каталога с генерируемым навыком kit')
  writeFileSync(join(dir, extra), 'лишний файл')
  const result = run(dir, 'generate', '--check')
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.ok(result.stdout.includes(extra), result.stdout)
  assert.equal(run(dir, 'generate').status, 0)
  assert.equal(existsSync(join(dir, extra)), false)
})
