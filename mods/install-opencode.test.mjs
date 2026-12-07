import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Реальный install-opencode.sh в git-репозитории с копией кита в .claude/ai-dev-kit.
// Регрессия: расчёт KIT_REL через `node -e` читал аргументы из process.argv[2]/[3],
// но у `node -e` первый пользовательский аргумент — argv[1] (пути скрипта нет),
// из-за чего установщик падал до создания opencode.jsonc.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'oc-install-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'project', '.claude', 'ai-dev-kit')
  mkdirSync(cwd, { recursive: true })
  for (const dir of ['mods', 'rules', 'registry']) cpSync(dir, join(cwd, dir), { recursive: true })
  cpSync('plugins/kit', join(cwd, 'plugins/kit'), { recursive: true, filter: (src) => !src.includes('node_modules') }) // делегат исполняет main.mts из копии кита (C2)
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: join(root, 'project') }).status, 0)
  const run = (args = []) => spawnSync('bash', ['.claude/ai-dev-kit/mods/install-opencode.sh', ...args],
    { cwd: join(root, 'project'), encoding: 'utf8', timeout: 30_000 })
  return {
    project: join(root, 'project'),
    run,
    config: () => JSON.parse(readFileSync(join(root, 'project', 'opencode.jsonc'), 'utf8')),
  }
}

test('O1: создаёт opencode.jsonc с реальным относительным путём к киту', t => {
  const f = fixture(t)
  const r = f.run()
  assert.equal(r.status, 0, r.error?.message ?? r.stdout + r.stderr)
  const cfg = f.config()
  assert.ok(cfg.skills.includes('./.claude/ai-dev-kit/plugins/kit/skills'))
  assert.ok(cfg.commands['pr-dashboard'] && cfg.commands.roadmap)
  assert.ok(cfg.plugins.includes('./.claude/ai-dev-kit/mods/pr-flow-opencode'))
  assert.ok(cfg.plugins.includes('./.claude/ai-dev-kit/mods/quick-actions-opencode'),
    'кнопки подключаются по умолчанию')
  assert.ok(readFileSync(join(f.project, 'AGENTS.md'), 'utf8')
    .includes('ai-dev-kit:rules:start'), 'AGENTS.md сгенерирован')
})

test('O2: повтор идемпотентен', t => {
  const f = fixture(t)
  assert.equal(f.run().status, 0)
  const before = readFileSync(join(f.project, 'opencode.jsonc'), 'utf8')
  assert.equal(f.run().status, 0)
  assert.equal(readFileSync(join(f.project, 'opencode.jsonc'), 'utf8'), before)
})

test('I4: --no-buttons оставляет pr-flow', t => {
  const f = fixture(t)
  assert.equal(f.run(['--no-buttons']).status, 0)
  assert.deepEqual(f.config().plugins, ['./.claude/ai-dev-kit/mods/pr-flow-opencode'])
})

test('O4: путь к скиллам остаётся относительным при запуске установщика через симлинк', t => {
  const f = fixture(t)
  const alias = join(f.project, 'alias')
  symlinkSync(f.project, alias, 'dir')
  const result = spawnSync('bash', [join(alias, '.claude/ai-dev-kit/mods/install-opencode.sh')],
    { cwd: f.project, encoding: 'utf8', timeout: 30_000 })

  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.deepEqual(f.config().skills, ['./.claude/ai-dev-kit/plugins/kit/skills'])
})
