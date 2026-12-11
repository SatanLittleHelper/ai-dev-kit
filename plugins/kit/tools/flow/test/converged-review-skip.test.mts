import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { getStatus } from '../src/flow.mts'
import { restartStage } from '../src/restart.mts'
import { submitDraft } from '../src/submit.mts'
import { waitForDecision } from '../src/wait.mts'
import { readState } from '../src/store.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'
import { begin, closeThrough, expectBlocked, expectOk, tempRoot } from './support.mts'

const now = new Date(2026, 11, 9)
const spec = '# Спецификация\n\nОписание поведения системы для проверки.'
const converged = { iter: 1, max: 3, verdict: 'NO_MAJOR_ISSUES', converged: true, blocking: 0, reportPath: 'review.md', atCap: false }
const issues = { ...converged, verdict: 'ISSUES_REMAIN', converged: false, blocking: 1 }
const atCap = { ...issues, iter: 3, atCap: true }

function config(root: string, documents: object) {
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, '.claude', 'dev-conventions.json'), JSON.stringify({ documents }))
}

function designDraft(root: string): string {
  const path = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, spec)
  return path
}

// Валидный по validators/plan.mts черновик плана. `ids` (например 'U1') добавляет декларацию Test IDs —
// нужна, когда в задаче согласован настоящий тест-план (режим `separate`: checkPlan требует, чтобы каждый
// ID тест-плана был объявлен ровно в одной задаче). Без `ids` — для случаев с пустым/заглушечным тест-планом.
function planDraft(text: string, ids?: string): string {
  return [
    '# План',
    '> **For agentic workers:** REQUIRED SUB-SKILL — реализация тестированием первым.',
    '## Global Constraints',
    'Правило rules/base/minimal-change.md ограничивает объём.',
    `### Task 1: Реализация ${text}`,
    ...(ids ? [`**Test IDs:** ${ids}`] : []),
    '- [ ] Шаг: применить правку и проверить поведение.',
    '',
  ].join('\n')
}

// U1 · первый цикл до схождения сохраняется (сторожевой).
test('U1: свежая стадия прогоняет ревью и открывает показ', () => {
  const root = tempRoot(); begin(root, 'A2'); seedRules(root)
  designDraft(root)
  const { runners, calls } = stubRunners({ review: [converged] })
  assert.equal(submitDraft({ root, cwd: root, id: 'A2', runners, now }).result, 'pending')
  assert.equal(calls.review.length, 1)
  assert.equal(calls.plannotator.length, 1)
})

// U2 · правка после done без аннотаций человека (через dismissed) — ревью не перезапускается.
test('U2: правка после done без аннотаций → новый показ без ре-ревью', () => {
  const root = tempRoot(); begin(root, 'A2'); seedRules(root)
  const draft = designDraft(root)
  const { runners, calls } = stubRunners({ review: [converged, converged] })
  const submit = () => submitDraft({ root, cwd: root, id: 'A2', runners, now })
  assert.equal(submit().result, 'pending')                                   // ревью → done, показ открыт
  writeFileSync(calls.plannotator[0].resultFile, JSON.stringify({ decision: 'dismissed' }))
  assert.equal(waitForDecision({ root, id: 'A2', timeoutMs: 0, runners, now }).result, 'dismissed')
  assert.equal(readState(root, 'A2')?.reviews?.spec?.status, 'done')
  writeFileSync(draft, `${spec}\n\nДоработка границ.`)                       // правка после done
  assert.equal(submit().result, 'pending')
  assert.equal(calls.review.length, 1, 'ревью после схождения не перезапускается')
  assert.equal(calls.plannotator.length, 2, 'переоткрыт показ')
})

// U7 · исход «no feedback» при done переоткрывает показ без ре-ревью.
test('U7: no-feedback при done переоткрывает показ без ре-ревью', () => {
  const root = tempRoot(); begin(root, 'A2'); seedRules(root)
  const draft = designDraft(root)
  const { runners, calls } = stubRunners({ review: [converged, converged], result: { nothingToSend: true } })
  const submit = () => submitDraft({ root, cwd: root, id: 'A2', runners, now })
  assert.equal(submit().result, 'pending')
  assert.equal(waitForDecision({ root, id: 'A2', timeoutMs: 0, runners, now }).result, 'needs-input')
  assert.equal(readState(root, 'A2')?.reviews?.spec?.status, 'done')
  writeFileSync(draft, `${spec}\n\nПояснение.`)
  assert.equal(submit().result, 'pending')
  assert.equal(calls.review.length, 1, 'ревью не перезапущено')
  assert.equal(calls.plannotator.length, 2, 'показ переоткрыт')
})

// Общая фикстура авто-маршрута: spec/test-plan закрыты файлами-заглушками, правка docs/spec.md
// создаёт дрейф; submit #1 → ревью done, авто-закрытие блокируется дрейфом; далее черновик плана правится.
function autoDriftFixture() {
  const root = tempRoot(); begin(root, 'A2')
  closeThrough(root, 'A2', 'test-plan')
  seedRules(root); config(root, { skipPlannotator: { plan: true } })
  const specFile = join(root, 'docs', 'spec.md')
  const accepted = readFileSync(specFile)
  writeFileSync(specFile, `${accepted}\n\nправка согласованной спеки (дрейф)`)
  const edited = planDraft('правки пропуска ревью')
  const draft = join(root, 'tmp', 'drafts', 'a2-plan.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, planDraft('исходного решения'))
  const { runners, calls } = stubRunners({ review: [converged, converged] })
  const submit = () => submitDraft({ root, cwd: root, id: 'A2', runners, now })
  expectBlocked(submit())                                // #1: ревью done, закрытие заблокировано дрейфом
  assert.equal(calls.review.length, 1)
  writeFileSync(draft, edited)                           // правка после done
  return { root, specFile, accepted, edited, calls, submit }
}

// U4 · дрейф-блок на done-стадии: остаётся blocked, но без ре-ревью (headline-кейс Prr-7342).
test('U4: дрейф-блок на done-стадии остаётся blocked, но без ре-ревью', () => {
  const { root, calls, submit } = autoDriftFixture()
  const response = expectBlocked(submit())               // #2: правка после done
  assert.match(response.reason, /расходится|docs\/spec\.md/, 'блок именно из-за дрейфа')
  assert.equal(calls.review.length, 1, 'ревью не перезапущено на дрейф-блоке')
  assert.equal(readState(root, 'A2')?.reviews?.plan?.status, 'done')
})

// U3 · снятый дрейф: авто-закрытие на новом тексте без ре-ревью и без ложного docReviewSkipped.
test('U3: снятый дрейф авто-закрывает стадию на новом тексте без ре-ревью и без docReviewSkipped', () => {
  const { root, specFile, accepted, edited, calls, submit } = autoDriftFixture()
  writeFileSync(specFile, accepted)                      // дрейф устранён → закрываемо
  const response = submit()                              // #2: правка после done + закрытие
  assert.equal(response.result, 'approved')
  if (response.result !== 'approved') return
  assert.equal(response.plannotatorSkipped, true)
  assert.equal(response.docReviewSkipped, undefined, 'сход ≠ пропуск по настройке (правило 1)')
  assert.equal(calls.review.length, 1)
  assert.equal(calls.plannotator.length, 0)
  assert.equal(readFileSync(resolve(root, response.target), 'utf8'), edited)
})

// U5 · flow restart снимает done → следующий submit ревьюит заново (сторожевой).
test('U5: restart снимает done, следующий submit ревьюит заново', () => {
  const root = tempRoot(); begin(root, 'A2'); seedRules(root)
  const draft = designDraft(root)
  const { runners, calls } = stubRunners({ review: [converged, converged] })
  const submit = () => submitDraft({ root, cwd: root, id: 'A2', runners, now })
  assert.equal(submit().result, 'pending')               // done, показ открыт
  expectOk(restartStage({ root, id: 'A2', stage: 'spec', reason: 'пересобрать', now }))
  assert.equal(readState(root, 'A2')?.reviews?.spec, undefined, 'restart чистит reviews[spec]')
  writeFileSync(draft, `${spec}\n\nПересборка после restart.`) // restart удалил черновик — пишем заново
  assert.equal(submit().result, 'pending')
  assert.equal(calls.review.length, 2, 'после снятия done ревью идёт снова')
})

// U6 · каскад invalidate снимает done у последующей стадии → ревью заново (done ставится реальными циклами;
// каскад требует, чтобы первая pending-стадия была не документной, иначе правка уйдёт в дрейф).
test('U6: invalidate каскадом снимает done у plan — следующий submit ревьюит заново', () => {
  const root = tempRoot(); begin(root, 'A2'); seedRules(root)
  config(root, { skipPlannotator: { spec: true, testPlan: true, plan: true } })   // все doc-стадии авто
  const { runners, calls } = stubRunners({ review: [converged, converged, converged, converged] })
  const submit = () => submitDraft({ root, cwd: root, id: 'A2', runners, now })
  const draftOf = (name: string, text: string): string => {
    const p = join(root, 'tmp', 'drafts', name); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); return p
  }
  draftOf('a2-design.md', spec)                          // spec → done → авто-закрытие
  assert.equal(submit().result, 'approved')
  draftOf('a2-test-plan.md', '# Тест-план\n\n## R1 · Требование\n\n**U1 · поведение**  [unit]\n- Дано: вход\n- Когда: вызов\n- Тогда: результат\n- Ловит: поломку\n')
  assert.equal(submit().result, 'approved')
  draftOf('a2-plan.md', planDraft('исходного решения', 'U1'))   // тест-план настоящий (карточка U1) → план объявляет Test IDs
  assert.equal(submit().result, 'approved')
  assert.equal(calls.review.length, 3)
  assert.equal(readState(root, 'A2')?.reviews?.plan?.status, 'done')
  const specFile = resolve(root, readState(root, 'A2')!.stages.find(s => s.name === 'spec')!.evidence!)
  writeFileSync(specFile, `${readFileSync(specFile, 'utf8')}\n\nправка согласованной спеки`) // pending=implement → каскад
  expectOk(getStatus({ root, id: 'A2' }))
  assert.equal(readState(root, 'A2')?.reviews?.plan, undefined, 'done-запись plan снята каскадом')
  draftOf('a2-design.md', `${spec}\n\nВозврат к спеке после сброса.`)
  assert.equal(submit().result, 'approved')              // ревью по сброшенной стадии идёт заново
  assert.equal(calls.review.length, 4, 'после каскадного сброса ревью-раннер вызван снова')
})

// U8 · exhausted на ручном маршруте: правка даёт blocked без перезапуска цикла (сторожевой).
test('U8: exhausted на ручном маршруте — правка даёт blocked без перезапуска цикла', () => {
  const root = tempRoot(); begin(root, 'A2'); seedRules(root)
  const draft = designDraft(root)
  const { runners, calls } = stubRunners({ review: [issues, issues, atCap] })
  const submit = () => submitDraft({ root, cwd: root, id: 'A2', runners, now })
  submit(); submit(); submit()                           // → exhausted (cap-hit)
  assert.equal(readState(root, 'A2')?.reviews?.spec?.status, 'exhausted')
  writeFileSync(draft, `${spec}\n\nПопытка правки.`)
  const blocked = expectBlocked(submit())                // ручной: требование «Не сошлись», не новый цикл
  assert.match(blocked.reason, /Не сошлись/, 'ручной exhausted требует раздел разногласий, а не новый цикл')
  assert.equal(calls.review.length, 3, 'новый цикл не начат')
})

// U9 · exhausted на авто-маршруте окончателен: правка цикл не перезапускает.
test('U9: exhausted на авто-маршруте — правка не перезапускает цикл', () => {
  const root = tempRoot(); begin(root, 'A2'); seedRules(root)
  config(root, { skipPlannotator: { spec: true } })
  const draft = designDraft(root)
  const { runners, calls } = stubRunners({ review: [issues, issues, issues, issues, atCap, converged] })
  const submit = () => submitDraft({ root, cwd: root, id: 'A2', runners, now })
  for (let i = 0; i < 5; i += 1) submit()                // → exhausted после пятой итерации
  writeFileSync(draft, `${spec}\n\nПравка для новой версии.`)
  assert.equal(submit().result, 'blocked')               // цикл не перезапускается
  assert.equal(calls.review.length, 5, 'после правки новый цикл не стартовал')
})
