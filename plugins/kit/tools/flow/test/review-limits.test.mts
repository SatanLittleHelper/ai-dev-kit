import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getStatus } from '../src/flow.mts'
import { nextPackage } from '../src/next.mts'
import { restartStage } from '../src/restart.mts'
import { readState, writeState } from '../src/store.mts'
import { submitDraft } from '../src/submit.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'
import { begin, closeThrough, expectBlocked, expectAgentPackage, expectOk, expectPackage, tempRoot } from './support.mts'

const now = new Date(2026, 11, 11)
const spec = '# Спецификация\n\nОписание поведения системы для проверки.'
const NOTE = 'Замечание ревью: позиции сторон не сошлись.'
const block = `<!-- plan-review:disagreement -->\n## Не сошлись\n\n${NOTE}\n<!-- plan-review-disagreement:end -->\n`

const issue = (iter: number, atCap = false) =>
  ({ iter, max: atCap ? iter : iter + 1, verdict: 'ISSUES_REMAIN', converged: false, blocking: 1, reportPath: `r${iter}.md`, atCap })

function config(root: string, documents: object) {
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, '.claude', 'dev-conventions.json'), JSON.stringify({ documents }))
}

// Спека на ручном (с человеком) или автоматическом (без человека, skipPlannotator) маршруте.
function fixture(mode: 'human' | 'auto', iterations: number) {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  if (mode === 'auto') config(root, { skipPlannotator: { spec: true } })
  const draft = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, spec)
  const outcomes = Array.from({ length: iterations }, (_, index) => issue(index + 1, index + 1 === iterations))
  const { runners, calls } = stubRunners({ review: outcomes })
  const submit = () => submitDraft({ root, cwd: root, id: 'A2', runners, now })
  return { root, draft, calls, submit }
}

const exhaust = (submit: () => { result: string }, iterations: number) => {
  for (let i = 0; i < iterations; i += 1) assert.equal(submit().result, 'review-feedback')
}

test('L1: лимит ревью — 3 итерации с человеком и 5 без человека', () => {
  const human = fixture('human', 3)
  human.submit()
  assert.equal(human.calls.review[0].max, 3)

  const auto = fixture('auto', 5)
  auto.submit()
  assert.equal(auto.calls.review[0].max, 5)
})

test('L2: без человека исчерпание после пятой итерации окончательно, правка текста цикл не перезапускает', () => {
  const { root, draft, calls, submit } = fixture('auto', 5)

  exhaust(submit, 5)
  assert.equal(readState(root, 'A2')?.reviews?.spec?.status, 'exhausted')

  writeFileSync(draft, `${spec}\n\nПравка после исчерпания.`)
  const refused = expectBlocked(submit())
  assert.match(refused.reason, /Не сошлись/)
  assert.equal(calls.review.length, 5, 'новый цикл не начат')
  assert.equal(readState(root, 'A2')?.reviews?.spec?.status, 'exhausted', 'исчерпание не сброшено')
})

test('L3: без человека «Не сошлись» к неизменённому тексту закрывает стадию и записывает разногласие', () => {
  const { root, draft, calls, submit } = fixture('auto', 5)
  exhaust(submit, 5)

  writeFileSync(draft, `${block}${spec}`)
  const response = submit()

  assert.equal(response.result, 'approved')
  if (response.result !== 'approved') return
  assert.equal(response.plannotatorSkipped, true)
  assert.equal(response.disagreement, true)
  assert.match(response.instruction ?? '', /человек/i)
  assert.equal(calls.review.length, 5)
  const state = readState(root, 'A2')
  assert.equal(state?.disagreements?.length, 1)
  assert.equal(state?.disagreements?.[0].stage, 'spec')
  assert.match(state?.disagreements?.[0].note ?? '', new RegExp(NOTE))
  assert.ok(existsSync(join(root, response.target)))
})

test('L4: с человеком «Не сошлись» к изменённому тексту не сбрасывает исчерпание', () => {
  const { root, draft, calls, submit } = fixture('human', 3)
  exhaust(submit, 3)

  writeFileSync(draft, `${block}${spec}\n\nПравка после ревью.\n`)
  expectBlocked(submit())

  assert.equal(readState(root, 'A2')?.reviews?.spec?.status, 'exhausted', 'запись ревью не удалена')
  assert.equal(calls.review.length, 3)
  writeFileSync(draft, `${spec}\n\nЕщё одна правка.`)
  expectBlocked(submit())
  assert.equal(calls.review.length, 3, 'цикл не перезапущен и после второй правки')
})

test('L5: разногласия показываются на стадии review и в статусе', () => {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  closeThrough(root, 'A2', 'local-test')
  const state = readState(root, 'A2')!
  state.disagreements = [{ stage: 'spec', target: 'docs/superpowers/specs/x-design.md', note: NOTE }]
  writeState(root, state)

  const work = expectAgentPackage(nextPackage({ root, now }))
  assert.equal(work.agentPackage.stage, 'review')
  const text = work.agentPackage.instructions.join('\n')
  assert.match(text, /не сошлись/i)
  assert.match(text, /docs\/superpowers\/specs\/x-design\.md/)
  assert.match(text, new RegExp(NOTE))

  const status = expectOk(getStatus({ root, id: 'A2' })) as unknown as { disagreements?: { stage: string }[] }
  assert.equal(status.disagreements?.[0].stage, 'spec')
})

test('L6: разногласия показываются и на документной стадии, где подключён человек', () => {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  closeThrough(root, 'A2', 'spec')
  const state = readState(root, 'A2')!
  state.disagreements = [{ stage: 'spec', target: 'docs/superpowers/specs/x-design.md', note: NOTE }]
  writeState(root, state)

  const work = expectPackage(nextPackage({ root, now }))
  assert.equal(work.stage, 'test-plan')
  assert.match(work.package.instructions.join('\n'), /не сошлись/i)
  assert.match(work.package.instructions.join('\n'), new RegExp(NOTE))
})

test('L7: flow restart — единственный способ начать ревью заново после исчерпания', () => {
  const { root, draft, calls, submit } = fixture('auto', 5)
  exhaust(submit, 5)

  const restarted = restartStage({ root, id: 'A2', stage: 'spec', reason: 'документ не про ту задачу', now })
  assert.equal(restarted.result, 'ok')
  assert.equal(readState(root, 'A2')?.reviews?.spec, undefined)

  writeFileSync(draft, `${spec}\n\nНовая редакция после перезапуска.`)
  const { runners, calls: fresh } = stubRunners({ review: [{ iter: 1, max: 5, verdict: 'NO_MAJOR_ISSUES', converged: true, blocking: 0, reportPath: 'r.md', atCap: false }] })
  const again = submitDraft({ root, cwd: root, id: 'A2', runners, now })

  assert.equal(again.result, 'approved')
  assert.equal(fresh.review.length, 1)
  assert.equal(calls.review.length, 5)
})
