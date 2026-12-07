import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { installProject, writeRegistry, KIT } from './install-support.mts'
import type { Runner } from '../src/update.mts'

const bare = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'kit-c7-')))

// runner: rev-parse→root (или code!=0), ls-files→gitlink (опц.), прочее код 0.
const gitRunner = (root: string, opts: { notGit?: boolean; gitlink?: boolean } = {}): Runner => ({
  has: () => true,
  run: (c, a) => {
    if (c === 'git' && a[0] === 'rev-parse') return opts.notGit ? { code: 128, stdout: '', stderr: '' } : { code: 0, stdout: `${root}\n`, stderr: '' }
    if (c === 'git' && a[0] === 'ls-files') return { code: 0, stdout: opts.gitlink ? `160000 ${'0'.repeat(40)} 0\t${KIT}\n` : '', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  },
})

test('C7-U1: вне git — blocked код 2 с причиной про git, без стек-трейса', () => {
  const root = bare()
  const out = dispatch(['setup'], root, gitRunner(root, { notGit: true }))
  assert.equal(out.code, 2)
  assert.match(out.stderr, /git/)
  assert.doesNotMatch(out.stderr, /at .*\.mts/)
})

test('C7-U2: устаревший pointer (gitlink + .git + нет реестра) → blocked --init --remote', () => {
  const root = bare()
  mkdirSync(join(root, KIT), { recursive: true })
  writeFileSync(join(root, KIT, '.git'), 'gitdir: ...\n')
  const out = dispatch(['setup'], root, gitRunner(root, { gitlink: true }))
  assert.equal(out.code, 2)
  assert.match(out.stderr, /submodule update --init --remote \.claude\/ai-dev-kit/)
})

test('C7-U3: неинициализированный submodule (gitlink, каталога нет) → blocked --init, БЕЗ --remote', () => {
  const root = bare()
  const out = dispatch(['setup'], root, gitRunner(root, { gitlink: true }))
  assert.equal(out.code, 2)
  assert.match(out.stderr, /git submodule update --init \.claude\/ai-dev-kit/)
  assert.doesNotMatch(out.stderr, /--remote/)
})

const rules = () => [
  { id: 'rule:RULES', kind: 'rule', source: './rules/RULES.md', imports: ['core.md'] },
  { id: 'rule:core', kind: 'rule', source: './rules/core.md' },
]
const claudeKit = () => {
  const root = installProject({ '.claude/dev-conventions.json': '{"kit":{"agents":["claude"]}}' })
  writeRegistry(join(root, KIT), [{ id: 'kit', kind: 'skill-plugin', source: './plugins/kit' }, ...rules()])
  return root
}
const envRunner = (root: string, lists: Record<string, string>, hasAll = true): { runner: Runner; calls: string[] } => {
  const calls: string[] = []
  return { calls, runner: { has: () => hasAll, run: (c, a) => {
    calls.push([c, ...a].join(' '))
    if (c === 'git' && a[0] === 'rev-parse') return { code: 0, stdout: `${root}\n`, stderr: '' }
    if (c === 'claude' && a[1] === 'list') return { code: 0, stdout: lists.claude ?? '[]', stderr: '' }
    if (c === 'codex' && a[1] === 'list') return { code: 0, stdout: lists.codex ?? '{"installed":[]}', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  } } }
}
const setupReport = (root: string, r: Runner) => JSON.parse(dispatch(['setup'], root, r).stdout)

test('C7-U4: агенты из kit.agents, иначе из файлов; agentsFrom; needs-input нет', () => {
  const rootCfg = installProject({ '.claude/dev-conventions.json': '{"kit":{"agents":["claude","codex"]}}' })
  writeRegistry(join(rootCfg, KIT), [{ id: 'kit', kind: 'skill-plugin', source: './plugins/kit' }, ...rules()])
  const lists = { claude: '[{"id":"kit@ai-dev-kit","scope":"user"}]', codex: '{"installed":[{"pluginId":"kit@ai-dev-kit","installed":true}]}' }
  const { runner: runCfg } = envRunner(rootCfg, lists)
  const byConfig = setupReport(rootCfg, runCfg)
  assert.deepEqual(byConfig.agents, ['claude', 'codex'])
  assert.equal(byConfig.agentsFrom, 'config')
  assert.notEqual(byConfig.result, 'needs-input')

  const root = installProject()
  writeRegistry(join(root, KIT), [{ id: 'kit', kind: 'skill-plugin', source: './plugins/kit', delivery: { opencode: { skillsFrom: './plugins/kit/skills' } } }, ...rules()])
  writeFileSync(join(root, 'opencode.jsonc'), '{}\n'); mkdirSync(join(root, '.codex'))
  const det = setupReport(root, envRunner(root, {}).runner)
  assert.deepEqual(det.agents, ['claude', 'codex', 'opencode'])
  assert.equal(det.agentsFrom, 'files')
  assert.notEqual(det.result, 'needs-input')
})

test('C7-U6: disabled-компонента не получает install-шага (источник статуса — delivery-оверрайд)', () => {
  const root = installProject({
    '.claude/dev-conventions.json': '{"kit":{"agents":["claude"]}}',
    '.claude/settings.json': '{"enabledPlugins":{"pr-flow@ai-dev-kit":false}}',
  })
  writeRegistry(join(root, KIT), [
    { id: 'kit', kind: 'skill-plugin', source: './plugins/kit' },
    { id: 'pr-flow', kind: 'mod', source: './mods/pr-flow', delivery: { claude: false } },
    ...rules(),
  ])
  const { runner, calls } = envRunner(root, { claude: '[{"id":"kit@ai-dev-kit","scope":"user"}]' })
  const rep = setupReport(root, runner)
  assert.equal(calls.some(l => /^claude plugin install pr-flow@/.test(l)), false)
  const pr = rep.install.components.find((c: { id: string }) => c.id === 'pr-flow')
  assert.equal(pr.status, 'disabled')
  assert.equal(pr.confirmed, undefined)
  assert.equal(rep.result, 'ok')
})

test('C7-U12: install.applied — реально переписанные файлы; повтор пуст', () => {
  const root = claudeKit()
  const first = JSON.parse(dispatch(['install', '--agents', 'claude'], root, envRunner(root, { claude: '[{"id":"kit@ai-dev-kit","scope":"user"}]' }).runner).stdout)
  assert.ok(Array.isArray(first.applied) && first.applied.includes('.claude/settings.json'))
  const second = JSON.parse(dispatch(['install', '--agents', 'claude'], root, envRunner(root, { claude: '[{"id":"kit@ai-dev-kit","scope":"user"}]' }).runner).stdout)
  assert.deepEqual(second.applied, [])
})

test('C7-U1b: битый .claude/settings.json → install-blocked → setup код 2 (расширение U1, покрытие install blocked)', () => {
  const root = installProject({
    '.claude/dev-conventions.json': '{"kit":{"agents":["claude"]}}',
    '.claude/settings.json': '{битый',
  })
  writeRegistry(join(root, KIT), [{ id: 'kit', kind: 'skill-plugin', source: './plugins/kit' }, ...rules()])
  const out = dispatch(['setup'], root, gitRunner(root))
  assert.equal(out.code, 2)
  assert.match(out.stderr, /settings\.json/)
})

test('C7-U7: без CLI агента — limits с текстом про claude, diagnostics без error, код 0', () => {
  const root = claudeKit()
  // Только CLI агентов отсутствуют; git/bash/plannotator доступны — чтобы limits-строка была именно про claude.
  const r: Runner = { has: (c) => ['git', 'bash', 'plannotator'].includes(c), run: (c, a) => {
    if (c === 'git' && a[0] === 'rev-parse') return { code: 0, stdout: `${root}\n`, stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  } }
  const out = dispatch(['setup'], root, r)
  assert.equal(out.code, 0)
  const rep = JSON.parse(out.stdout)
  assert.ok(rep.limits.some((l: string) => /claude/.test(l)))
  assert.equal(rep.diagnostics.some((d: { status: string }) => d.status === 'error'), false)
})

test('C7-U10: diagnostics — только зоны вне envelope', () => {
  const root = claudeKit()
  const rep = setupReport(root, envRunner(root, { claude: '[{"id":"kit@ai-dev-kit","scope":"user"}]' }).runner)
  const ids = rep.diagnostics.map((d: { id: string }) => d.id)
  assert.equal(ids.some((i: string) => /:confirmed:installed:/.test(i)), false)
  assert.equal(ids.some((i: string) => /:written:plugin:/.test(i)), false)
  assert.ok(ids.some((i: string) => /plannotator/.test(i)))
  assert.ok(ids.some((i: string) => /:confirmed:file:.*hooks/.test(i)))
  assert.ok(ids.some((i: string) => /:confirmed:node/.test(i)))
})

test('C7-U8: opencode — limits «перечитывает конфиг на лету»; restartAgents без opencode', () => {
  const root = installProject({ '.claude/dev-conventions.json': '{"kit":{"agents":["opencode"]}}' })
  writeRegistry(join(root, KIT), [{ id: 'kit', kind: 'skill-plugin', source: './plugins/kit', delivery: { opencode: { skillsFrom: './plugins/kit/skills' } } }, ...rules()])
  const rep = setupReport(root, envRunner(root, {}).runner)
  assert.ok(rep.limits.some((l: string) => /перечитывает конфиг на лету/.test(l)))
  assert.equal((rep.install.restartAgents ?? []).includes('opencode'), false)
})

test('C7-U5: первый setup пишет артефакты (applied), повтор — applied пуст, уже было непуст, коды равны', () => {
  const root = claudeKit()
  const lists = { claude: '[{"id":"kit@ai-dev-kit","scope":"user"}]' }
  const first = dispatch(['setup'], root, envRunner(root, lists).runner)
  const firstEnv = JSON.parse(first.stdout).install
  assert.ok(firstEnv.applied.includes('.claude/settings.json'))
  const snapshot = (rel: string) => readFileSync(join(root, rel), 'utf8')
  const before = snapshot('.claude/settings.json')
  const second = dispatch(['setup'], root, envRunner(root, lists).runner)
  assert.equal(second.code, first.code)
  assert.deepEqual(JSON.parse(second.stdout).install.applied, [])
  assert.match(dispatch(['setup', '--text'], root, envRunner(root, lists).runner).stdout, /уже было:\n(?:  [^\n]+\n)+требует действий:/)
  assert.equal(snapshot('.claude/settings.json'), before)
})

test('C7-U9: --text — порядок блоков; Перезапустите и /hooks в требует действий, applied в подготовлено', () => {
  const root = installProject({ '.claude/dev-conventions.json': '{"kit":{"agents":["claude","codex"]}}' })
  writeRegistry(join(root, KIT), [{ id: 'kit', kind: 'skill-plugin', source: './plugins/kit' }, ...rules()])
  const lists = { claude: '[{"id":"kit@ai-dev-kit","scope":"user"}]', codex: '{"installed":[{"pluginId":"kit@ai-dev-kit","installed":true}]}' }
  const text = dispatch(['setup', '--text'], root, envRunner(root, lists).runner).stdout
  const p = (s: string) => text.indexOf(s)
  assert.ok(p('подготовлено:') < p('уже было:') && p('уже было:') < p('требует действий:'), `порядок блоков: ${JSON.stringify(text)}`)
  assert.match(text, /подготовлено:[\s\S]*\.claude\/settings\.json/)
  assert.match(text, /требует действий:[\s\S]*Перезапустите: claude/)
  assert.match(text, /требует действий:[\s\S]*\/hooks/)
})

test('C7-U11: install ok + починяемая error-зона (hook-файл удалён из копии) → код 1, в diagnostics, вне limits, в требует действий', () => {
  const root = claudeKit()
  dispatch(['setup'], root, envRunner(root, { claude: '[{"id":"kit@ai-dev-kit","scope":"user"}]' }).runner)
  rmSync(join(root, KIT, 'rules/hooks/kit-sync.js'))
  const out = dispatch(['setup'], root, envRunner(root, { claude: '[{"id":"kit@ai-dev-kit","scope":"user"}]' }).runner)
  assert.equal(out.code, 1)
  const rep = JSON.parse(out.stdout)
  const hookErr = rep.diagnostics.find((d: { id: string; status: string }) => /:confirmed:file:.*kit-sync\.js/.test(d.id) && d.status === 'error')
  assert.ok(hookErr, 'нет error-зоны kit-sync.js в diagnostics')
  assert.equal(rep.limits.some((l: string) => /kit-sync/.test(l)), false)
  assert.match(dispatch(['setup', '--text'], root, envRunner(root, { claude: '[{"id":"kit@ai-dev-kit","scope":"user"}]' }).runner).stdout, /требует действий:[\s\S]*kit-sync\.js/)
})
