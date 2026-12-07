import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { skipStage } from '../src/flow.mts'
import { defaultRunners } from '../src/runners.mts'
import type { ReviewHandoff, ReviewOutcome, Runners } from '../src/runners.mts'
import { submitDraft } from '../src/submit.mts'
import { begin, closeThrough, expectOk, tempRoot } from './support.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'

const NOW = new Date(2026, 11, 7)
const TEST_PLAN = ['# Тест-план', '', '## R1 · Требование', '', '**U1 · поведение**  [unit]', '- Дано: вход', '- Когда: вызов', '- Тогда: результат', '- Ловит: поломку', ''].join('\n')
const PLAN = ['# План реализации', '> **For agentic workers:** Выполнить шаги.', '## Global Constraints', 'Правило minimal-change обязательно.', '## Тест-кейсы', '**U1 · Поведение** [unit]', '### Task 1: Добавить поддержку', '**Test IDs:** U1', '- [ ] Изменить рабочий код.', ''].join('\n\n')
const TASK: ReviewHandoff = { handoff: true, agent: 'subagent', iter: 1, promptPath: '.doc-review/x/iter-1-prompt.md', reportPath: '.doc-review/x/iter-1-report-ab.md' }
const outcome = (over: Partial<ReviewOutcome>): ReviewOutcome => ({ iter: 1, max: 3, verdict: 'ISSUES_REMAIN', converged: false, blocking: 1, reportPath: '.doc-review/x/iter-1-report.md', atCap: false, ...over })

function writeDraft(root: string, name: string, content: string): string {
  const path = join(root, 'tmp', 'drafts', name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

function atTestPlan() {
  const root = tempRoot()
  begin(root, 'A2')
  closeThrough(root, 'A2', 'spec')
  seedRules(root)
  return { root, path: writeDraft(root, 'a2-test-plan.md', TEST_PLAN) }
}

function atPlan() {
  const root = tempRoot()
  begin(root, 'A2')
  closeThrough(root, 'A2', 'spec')
  expectOk(skipStage({ root, id: 'A2', stage: 'test-plan', reason: 'combined: одна задача' }))
  seedRules(root)
  writeDraft(root, 'a2-plan.md', PLAN)
  return { root }
}

const submit = (root: string, runners: Runners) => submitDraft({ root, cwd: root, id: 'A2', runners, now: NOW }) as unknown as Record<string, string>

test('U18: задание превращается в review-handoff', () => {
  const { root } = atPlan()
  const { runners, calls } = stubRunners({ review: [TASK] })

  const response = submit(root, runners)

  assert.deepEqual([response.result, response.stage, response.promptPath, response.reportPath], ['review-handoff', 'plan', TASK.promptPath, TASK.reportPath])
  assert.match(response.instruction, /flow submit/)
  assert.equal(calls.plannotator.length, 0)
})

test('U19: повторный submit не сбрасывает петлю', () => {
  const { root } = atTestPlan()
  const { runners } = stubRunners({ review: [TASK, outcome({})] })
  let resets = 0
  runners.review.reset = () => { resets++ }

  assert.equal(submit(root, runners).result, 'review-handoff')
  const response = submit(root, runners)

  assert.equal(response.result, 'review-feedback')
  assert.equal(resets, 1)
})

test('U20: сходимость ведёт к показу', () => {
  const { root } = atTestPlan()
  const { runners, calls } = stubRunners({ review: [TASK, outcome({ converged: true, verdict: 'NO_MAJOR_ISSUES', blocking: 0 })] })
  const finished: string[] = []
  runners.review.finish = ({ reason }) => { finished.push(reason) }

  assert.equal(submit(root, runners).result, 'review-handoff')
  const response = submit(root, runners)

  assert.equal(response.result, 'pending')
  assert.deepEqual(finished, ['converged'])
  assert.equal(calls.plannotator.length, 1)
})

test('U21: правка черновика между заданием и отчётом не блокирует стадию', () => {
  const { root, path } = atTestPlan()
  const { runners } = stubRunners({ review: [TASK, TASK] })

  assert.equal(submit(root, runners).result, 'review-handoff')
  writeFileSync(path, `${TEST_PLAN}\nУточнение.\n`)

  assert.equal(submit(root, runners).result, 'review-handoff')
})

test('U22: настоящий sidecar без CLI доводит flow до задания', (t) => {
  const { root } = atTestPlan()
  const keys = ['SIDECAR_BIN_CODEX', 'SIDECAR_BIN_CLAUDE', 'SIDECAR_BIN_OPENCODE']
  const saved = keys.map((key) => process.env[key])
  for (const key of keys) process.env[key] = '/nonexistent/sidecar-bin'
  t.after(() => keys.forEach((key, index) => {
    if (saved[index] === undefined) delete process.env[key]
    else process.env[key] = saved[index]
  }))
  const { runners } = stubRunners()

  const response = submit(root, { ...runners, review: defaultRunners.review })

  assert.equal(response.result, 'review-handoff', JSON.stringify(response))
  assert.equal(response.agent, 'subagent')
  assert.ok(existsSync(join(root, response.promptPath)))
  assert.ok(!existsSync(join(root, response.reportPath)))
})
