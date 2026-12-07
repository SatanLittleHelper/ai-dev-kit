import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { installProject, read, writeRegistry } from './install-support.mts'
import { NESTJS } from './fixtures.mts'
import type { Runner } from '../src/update.mts'

const noRunner = (): { runner: Runner; calls: string[] } => {
  const calls: string[] = []
  return { calls, runner: { has: () => false, run: (c, a) => { calls.push([c, ...a].join(' ')); return { code: 0, stdout: '', stderr: '' } } } }
}
const tree = (root: string): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const rel of readdirSync(root, { recursive: true, encoding: 'utf8' }).map(String)) {
    if (rel.startsWith('.git') || rel.includes('.kit-')) continue
    try { out[rel] = read(root, rel) } catch { /* каталог */ }
  }
  return out
}
const setFixture = () => {
  const root = installProject({ 'package.json': '{"dependencies":{"@nestjs/core":"11"}}' })
  writeRegistry(join(root, '.claude/ai-dev-kit'), [
    { id: 'kit', kind: 'skill-plugin', source: './plugins/kit', delivery: { claude: false } },
    { id: 'pr-flow', kind: 'mod', source: './mods/pr-flow' },
    { id: 'roadmap', kind: 'skill', source: './plugins/kit/skills/roadmap' },
    { id: 'tool:flow', kind: 'tool', source: './plugins/kit/tools/flow' },
    { id: 'nestjs-best-practices', kind: 'external-plugin', source: { ...NESTJS }, delivery: { claude: { strict: false, skills: ['./skills/nestjs-best-practices'] } } },
  ])
  return root
}

test('U9 набор=membership(delivery!==false); no-artifacts достижим; стек по package.json', () => {
  const root = setFixture()
  const { runner } = noRunner()
  const env = JSON.parse(dispatch(['install', '--agents', 'claude'], root, runner).stdout)
  const byId = Object.fromEntries(env.components.filter((c: any) => c.channel === 'claude').map((c: any) => [c.id, c.status]))
  assert.equal(byId.kit, 'disabled'); assert.equal(byId['pr-flow'], 'installed')
  assert.equal(byId.roadmap, 'no-artifacts', 'skill-запись: membership claude-проекции пуст → no-artifacts (не installed из : true)')
  assert.equal(byId['tool:flow'], 'no-artifacts')
  assert.equal(byId['nestjs-best-practices'], 'installed', 'стек с @nestjs/core в package.json → installed (детект в project.mts)')
  const s = JSON.parse(read(root, '.claude/settings.json'))
  assert.equal(s.enabledPlugins['pr-flow@ai-dev-kit'], true)
  assert.equal(s.enabledPlugins['nestjs-best-practices@ai-dev-kit'], true)
  assert.equal('kit@ai-dev-kit' in s.enabledPlugins, false)
})

test('U8 --dry-run: побайтово ни изменений, ни вызовов, план показан, код 0', () => {
  const root = setFixture(); const before = tree(root); const { runner, calls } = noRunner()
  const r = dispatch(['install', '--agents', 'claude', '--dry-run'], root, runner)
  assert.equal(r.code, 0, r.stdout + JSON.stringify(calls))
  assert.deepEqual(tree(root), before)
  assert.deepEqual(calls.filter(l => !l.startsWith('git rev-parse')), [], 'dry-run не исполняет внешние шаги (кроме читающего gitRoot)')
  const plan = JSON.parse(r.stdout)
  assert.ok(plan.dryRun === true)
  assert.ok(plan.components.some((c: any) => c.id === 'pr-flow' && c.channel === 'claude'), 'dry-run перечисляет компоненты (pr-flow)')
  assert.ok(plan.steps.some((s: any) => /plugin install pr-flow@ai-dev-kit/.test(s.command)), 'dry-run перечисляет ПЛАНИРУЕМЫЕ внешние шаги, не исполняя их')
})

test('U14 повторный install идемпотентен (байт-в-байт, без дублей)', () => {
  const root = setFixture(); const { runner } = noRunner()
  dispatch(['install', '--agents', 'claude'], root, runner)
  const first = tree(root)
  assert.equal(dispatch(['install', '--agents', 'claude'], root, runner).code, 0)
  assert.deepEqual(tree(root), first)
})

test('U13 сбой записи на 2-м артефакте — ни осиротевших tmp, generic Error→код 1, повтор сходится к 0', () => {
  const root = setFixture(); const { runner } = noRunner()
  process.env.KIT_INSTALL_FAIL_APPLY = '2'
  const broken = dispatch(['install', '--agents', 'claude'], root, runner)
  assert.equal(broken.code, 1, 'applyArtifacts бросил Error → install ловит generic→failed (не кидает наружу)')
  delete process.env.KIT_INSTALL_FAIL_APPLY
  const tmp = readdirSync(root, { recursive: true, encoding: 'utf8' }).map(String).filter(p => p.includes('.kit-'))
  assert.deepEqual(tmp, [])
  assert.equal(dispatch(['install', '--agents', 'claude'], root, runner).code, 0)
})
