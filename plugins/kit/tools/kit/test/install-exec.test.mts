import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import type { Runner } from '../src/update.mts'
import { installProject, read, writeRegistry } from './install-support.mts'

const claudeSet = () => {
  const root = installProject({ '.claude/dev-conventions.json': '{"kit":{"agents":["claude"]}}' })
  writeRegistry(join(root, '.claude/ai-dev-kit'), [{ id: 'kit', kind: 'skill-plugin', source: './plugins/kit' }, { id: 'pr-flow', kind: 'mod', source: './mods/pr-flow' }])
  return root
}

test('U11 без --agents/kit.agents/файлов — needs-input, код 2, ноль изменений', () => {
  const root = installProject()
  const calls: string[] = []
  const runner: Runner = { has: () => false, run: (c, a) => { calls.push([c, ...a].join(' ')); return { code: 0, stdout: '', stderr: '' } } }
  const r = dispatch(['install'], root, runner)
  assert.equal(r.code, 2)
  const env = JSON.parse(r.stdout)
  assert.equal(env.result, 'needs-input'); assert.ok(env.question && Array.isArray(env.agents))
  assert.ok(!calls.some(l => l.startsWith('claude plugin')), 'needs-input не исполняет')
})

test('U12 отказ claude plugin install — код 1, пошаговый статус, артефакты не откачены', () => {
  const root = claudeSet()
  const calls: string[] = []
  const runner: Runner = { has: c => c === 'claude', run: (c, a) => { const line = [c, ...a].join(' '); calls.push(line)
    if (line.startsWith('claude plugin install')) return { code: 1, stdout: '', stderr: 'boom' }
    if (line === 'git rev-parse --show-toplevel') return { code: 0, stdout: `${root}\n`, stderr: '' }
    return { code: 0, stdout: '', stderr: '' } } }
  const r = dispatch(['install', '--agents', 'claude'], root, runner)
  assert.equal(r.code, 1)
  const env = JSON.parse(r.stdout)
  assert.equal(env.steps.find((s: any) => /claude plugin install/.test(s.command))?.status, 'failed')
  assert.match(read(root, '.claude/settings.json'), /ai-dev-kit/) // применение не откачено
})

const rec = (root: string) => { const calls: string[] = []; const runner: Runner = { has: c => c === 'claude', run: (c, a) => { const line = [c, ...a].join(' '); calls.push(line); if (line === 'git rev-parse --show-toplevel') return { code: 0, stdout: `${root}\n`, stderr: '' }; return { code: 0, stdout: '', stderr: '' } } }; return { calls, runner } }

test('U15 install --bootstrap эмитит ВСЕ хуки+dependencies+defaults+legacy; CLAUDE.md пишет адаптер', () => {
  const root = claudeSet(); const { calls, runner } = rec(root)
  assert.equal(dispatch(['install', '--bootstrap', '--agents', 'claude'], root, runner).code, 0)
  for (const h of ['install-hook.sh', 'install-kit-sync.sh', 'install-flow-guard.sh', 'install-pre-push.sh'])
    assert.ok(calls.some(l => l.includes(`rules/hooks/${h}`)), `нет ${h}`)
  assert.ok(calls.some(l => l.includes('dependencies/install.sh')))
  assert.ok(calls.some(l => l.includes('defaults/install-dev-conventions.sh')))
  assert.ok(calls.some(l => l.includes('migrate-legacy-skills.sh')), '--bootstrap=full добавляет legacy-миграцию (setup.sh-контракт)')
  assert.match(read(root, 'CLAUDE.md'), /@\.claude\/ai-dev-kit\/rules\/RULES\.md/)
})

test('U10 позиционные имена: только названные, bootstrap OFF (без --bootstrap)', () => {
  const root = claudeSet(); const { calls, runner } = rec(root)
  assert.equal(dispatch(['install', 'kit', '--agents', 'claude'], root, runner).code, 0)
  assert.ok(calls.some(l => /plugin install kit@ai-dev-kit/.test(l)))
  assert.equal(calls.some(l => /plugin install pr-flow@ai-dev-kit/.test(l)), false, 'pr-flow вне списка')
  assert.equal(calls.some(l => l.includes('rules/hooks/')), false, 'без --bootstrap нет bootstrap-шагов')
})
