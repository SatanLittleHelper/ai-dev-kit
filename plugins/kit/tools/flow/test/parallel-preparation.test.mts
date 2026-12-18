import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPlan } from '../src/validators/plan.mts'
import { nextPackage } from '../src/next.mts'
import { closeDoc, reachBranches, startParallel } from './parallel-support.mts'
import { seedRules } from './rules-support.mts'
import { closeNotApplicable, coverageProblems, crossCheck } from '../src/parallel/preparation.mts'
import { emptyParallel } from '../src/parallel/types.mts'
import type { TaskState } from '../src/types.mts'

const SPEC = '# Спека\n\n## Требования\n\n1. Первое.\n2. Второе.\n3. Третье.\n'
const NOW = new Date(2026, 11, 17)

test('U4: требование без кейсов и обоснования не проходит; спека без требований даёт ошибку', () => {
  const plan = ['## R1 · Первое', '', '**U1 · поведение**  [unit]', '', '## R2 · Второе', '', 'Не покрываем: нет наблюдаемого эффекта', '', '## R3 · Третье', ''].join('\n')
  const problems = coverageProblems(SPEC, plan)

  assert.equal(problems.length, 1)
  assert.match(problems[0], /R3/)
  assert.match(coverageProblems('# Спека без раздела', plan)[0], /требования/)
})

test('U16: на маршруте parallel план реализации пишется и принимается без тест-плана и его ID', () => {
  const plan = ['> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.', '', '## Global Constraints', '', '- rules/base/minimal-change.md', '', '### Task 1: Реализация', '', '- [ ] Шаг', ''].join('\n')

  assert.deepEqual(checkPlan(plan, { testPlan: { mode: 'none' } }).problems, [])
  const fresh = startParallel('B1')
  seedRules(fresh.root)
  closeDoc(fresh.root, fresh.id, 'spec')
  const response = nextPackage({ root: fresh.root, id: fresh.id, now: NOW, agent: 'claude' })
  assert.equal('package' in response && response.package.stage, 'plan')
  assert.equal('package' in response && response.package.testPlan?.mode, 'none')
  assert.doesNotMatch(JSON.stringify(response), /Тест-план согласован|ID тест-плана/)
})

test('U17: покрытие каждого плана проверяется отдельно, противоречие общего контракта названо', () => {
  const plan = '### Task 1: Первое\n\n**Требования:** R1\n\nКонтракт: ответ ошибки = 404\n'
  const tests = ['## R1 · Первое', '', '**U1 · поведение**  [unit]', '', 'Контракт: ответ ошибки = 410', '', '## R2 · Второе', '', 'Не покрываем: нет эффекта', '', '## R3 · Третье', '', '**U2 · поведение**  [unit]', ''].join('\n')
  const problems = crossCheck(SPEC, plan, tests)

  assert.equal(problems.some(problem => /план реализации.*R2/.test(problem)), true)
  assert.equal(problems.some(problem => /план реализации.*R3/.test(problem)), true)
  assert.equal(problems.some(problem => /ответ ошибки/.test(problem)), true)
})

test('U18: ветка без интеграционных и e2e-проверок закрывается только по согласованному обоснованию', () => {
  const state: TaskState = { id: 'A1', stages: [], parallel: emptyParallel() }

  const approved = '## Неприменимо\n\nИнтеграционные и e2e-проверки неприменимы: нет границ.\n'

  assert.equal(closeNotApplicable(state, { reason: 'нет границ', testPlanHash: undefined, testPlanText: approved }).ok, false)
  assert.equal(closeNotApplicable(state, { reason: '', testPlanHash: 'T1', testPlanText: approved }).ok, false)
  assert.equal(closeNotApplicable(state, { reason: 'нет границ', testPlanHash: 'T1', testPlanText: '## R1 · Требование\n' }).ok, false)
  assert.equal(closeNotApplicable(state, { reason: 'нет границ', testPlanHash: 'T1', testPlanText: approved }).ok, true)
  assert.deepEqual(state.parallel!.testNotApplicable, { reason: 'нет границ', testPlanHash: 'T1' })
})
