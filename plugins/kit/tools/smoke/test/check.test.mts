import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../cli/main.mts', import.meta.url))
const SMOKE = { testing: { smoke: { specs: ['e2e/*.fast.spec.ts'], exclude: ['e2e/*.visual.fast.spec.ts'] } } }
const TAGGED = "test('a', { tag: '@smoke' }, async () => {})\n"
const PLAIN = "test('a', async () => {})\n"

function project(files: Record<string, string>, config: object | null = SMOKE): string {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-'))
  const all = config ? { '.claude/dev-conventions.json': JSON.stringify(config), ...files } : files

  for (const [name, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }

  return dir
}

const run = (cwd: string) => spawnSync(process.execPath, [CLI], { cwd, encoding: 'utf8' })

test('U1: без настройки testing.smoke проверка ничего не делает', () => {
  const result = run(project({ 'e2e/a.fast.spec.ts': PLAIN }, null))
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, '')
})

test('U2: все спеки с тегом, в том числе тег в массиве', () => {
  const result = run(project({
    'e2e/a.fast.spec.ts': TAGGED,
    'e2e/b.fast.spec.ts': "test('b', { tag: ['@slow', '@smoke'] }, async () => {})\n",
  }))
  assert.equal(result.status, 0, result.stdout + result.stderr)
})

test('U3: спек без тега назван, код 3', () => {
  const result = run(project({ 'e2e/a.fast.spec.ts': TAGGED, 'e2e/b.fast.spec.ts': PLAIN }))
  assert.equal(result.status, 3)
  assert.match(result.stdout, /e2e\/b\.fast\.spec\.ts/)
  assert.doesNotMatch(result.stdout, /e2e\/a\.fast\.spec\.ts/)
})

test('U4: исключённые спеки не проверяются', () => {
  const result = run(project({ 'e2e/a.fast.spec.ts': TAGGED, 'e2e/a.visual.fast.spec.ts': PLAIN }))
  assert.equal(result.status, 0, result.stdout + result.stderr)
})

test('U5: шаблон без файлов — ошибка настройки', () => {
  const result = run(project({ 'other/a.fast.spec.ts': TAGGED }))
  assert.equal(result.status, 3)
  assert.match(result.stdout, /не нашёл файлов/)
})

test('U6: личный конфиг перекрывает общий', () => {
  const dir = project({
    'e2e/a.fast.spec.ts': PLAIN,
    '.claude/dev-conventions.local.json': JSON.stringify({ testing: { smoke: { exclude: ['e2e/a.fast.spec.ts'] } } }),
    'e2e/b.fast.spec.ts': TAGGED,
  })
  const result = run(dir)
  assert.equal(result.status, 0, result.stdout + result.stderr)
})
