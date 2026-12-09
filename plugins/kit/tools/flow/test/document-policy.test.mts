import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { skipStage } from '../src/flow.mts'
import { targetPath } from '../src/paths.mts'
import { submitDraft } from '../src/submit.mts'
import { waitForDecision } from '../src/wait.mts'
import { readState } from '../src/store.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'
import { begin, closeThrough, expectBlocked, expectOk, tempRoot } from './support.mts'

const now = new Date(2026, 11, 8)
const spec = '# Спецификация\n\nОписание поведения системы для проверки.'
const converged = {
  iter: 1, max: 3, verdict: 'NO_MAJOR_ISSUES', converged: true,
  blocking: 0, reportPath: 'review.md', atCap: false,
}
const issues = { ...converged, verdict: 'ISSUES_REMAIN', converged: false, blocking: 1 }

// Блок разногласий в неразмеченном Markdown: между открывающим и закрывающим комментариями (review.mts).
const dispute = '<!-- plan-review:disagreement -->\n## Не сошлись\n\nПозиции сторон.\n<!-- plan-review-disagreement:end -->\n'

function config(root: string, documents: object, local = false) {
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, '.claude', local ? 'dev-conventions.local.json' : 'dev-conventions.json'), JSON.stringify({ documents }))
}

function fixture() {
  const root = tempRoot()
  const id = 'A2'
  begin(root, id)
  seedRules(root)
  const draft = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, spec)
  const { runners, calls } = stubRunners({ review: [converged] })
  return { root, id, draft, runners, calls, submit: () => submitDraft({ root, cwd: root, id, runners, now }) }
}

test('U1: личный false восстанавливает показ спеки', () => {
  const { root, calls, submit } = fixture()
  config(root, { skipPlannotator: { spec: true } })
  config(root, { skipPlannotator: { spec: false } }, true)
  assert.equal(submit().result, 'pending')
  assert.equal(calls.plannotator.length, 1)
})

test('U2: замечания дизайн-ревью предшествуют показу спеки', () => {
  const { calls, runners, submit } = fixture()
  runners.review.run = options => { calls.review.push(options); return issues }
  assert.equal(submit().result, 'review-feedback')
  assert.deepEqual(calls.review.map(({ type }) => type), ['design'])
  assert.equal(calls.plannotator.length, 0)
})

test('U3: после замечаний человека изменённый черновик идёт на новый показ без повторного ревью', () => {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  const draft = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, spec)
  const { runners, calls } = stubRunners({ review: [converged] })
  const submit = () => submitDraft({ root, cwd: root, id: 'A2', runners, now })

  assert.equal(submit().result, 'pending')
  assert.equal(calls.review.length, 1)
  writeFileSync(calls.plannotator[0].resultFile, JSON.stringify({ decision: 'annotated', feedback: 'Уточнить поведение' }))
  assert.equal(waitForDecision({ root, id: 'A2', timeoutMs: 0, runners, now }).result, 'annotated')

  writeFileSync(draft, `${spec}\n\nУточнение границ.`)
  assert.equal(submit().result, 'pending')
  assert.equal(calls.review.length, 1, 'повторное ревью до approved не запускается')
  assert.equal(calls.plannotator.length, 2, 'новый показ исправленной версии открывается')
})

test('U4: сохранённая спека имеет хеш, а Plannotator не запускается', () => {
  const { root, id, calls, submit } = fixture()
  config(root, { skipPlannotator: { spec: true } })
  const response = submit()
  assert.equal(response.result, 'approved')
  if (response.result !== 'approved') return
  const state = readState(root, id)
  assert.equal(readFileSync(resolve(root, response.target), 'utf8'), spec)
  assert.ok(state?.stages.find(stage => stage.name === 'spec')?.hash)
  assert.equal(state?.session, undefined)
  assert.equal(calls.plannotator.length, 0)
})

test('U5: блокирующий вердикт не закрывает стадию, а исправленный черновик начинает новый цикл', () => {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  const draft = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, spec)
  config(root, { skipPlannotator: { spec: true } })
  const { runners, calls } = stubRunners({ review: [issues, issues, { ...issues, iter: 3, atCap: true }, converged] })
  const submit = () => submitDraft({ root, cwd: root, id: 'A2', runners, now })

  assert.deepEqual([submit().result, submit().result, submit().result], ['review-feedback', 'review-feedback', 'review-feedback'])
  const target = join(root, targetPath(readState(root, 'A2')!, 'spec', now))
  assert.equal(existsSync(target), false, 'без чистого вердикта целевой файл не создаётся')
  assert.equal(submit().result, 'blocked', 'неизменённый исчерпанный черновик не перезапускает цикл')
  assert.equal(calls.review.length, 3)

  writeFileSync(draft, `${spec}\n\nУточнение по замечаниям.`)
  const response = submit()
  assert.equal(response.result, 'approved')
  if (response.result !== 'approved') return
  assert.equal(response.plannotatorSkipped, true)
  assert.equal(calls.review.length, 4)
  assert.equal(readFileSync(target, 'utf8'), `${spec}\n\nУточнение по замечаниям.`)
})

test('U6: чужой целевой файл защищён от автоматической записи', () => {
  const { root, id, draft, calls, submit } = fixture()
  config(root, { skipDocReview: { spec: true }, skipPlannotator: { spec: true } })
  const target = join(root, targetPath(readState(root, id)!, 'spec', now))
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, 'чужой документ')

  const response = expectBlocked(submit())
  assert.match(response.reason, /чужой|существует/i)
  assert.equal(readFileSync(target, 'utf8'), 'чужой документ')
  assert.equal(readFileSync(draft, 'utf8'), spec, 'черновик остаётся для повторной отправки')
  assert.equal(calls.plannotator.length, 0)
})

test('U7: восстановление более раннего документа разблокирует автоматическое сохранение', () => {
  const root = tempRoot()
  const id = 'A2'
  begin(root, id)
  closeThrough(root, id, 'spec')
  seedRules(root)
  config(root, { skipDocReview: { testPlan: true }, skipPlannotator: { testPlan: true } })
  const specFile = join(root, 'docs', 'spec.md')
  const accepted = readFileSync(specFile)
  writeFileSync(specFile, 'правка во время работы над тест-планом')
  const draft = join(root, 'tmp', 'drafts', 'a2-test-plan.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, ['# Тест-план', '', '## R1 · Требование', '', '**U1 · поведение**  [unit]', '- Дано: вход', '- Когда: вызов', '- Тогда: результат', '- Ловит: поломку', ''].join('\n'))
  const { runners, calls } = stubRunners({ review: [converged] })
  const submit = () => submitDraft({ root, cwd: root, id, runners, now })

  const blocked = expectBlocked(submit())
  assert.match(blocked.reason, /docs\/spec\.md/, 'отказ указывает путь раннего документа')
  assert.equal(calls.plannotator.length, 0)

  writeFileSync(specFile, accepted)
  assert.equal(submit().result, 'approved')
  const state = readState(root, id)
  assert.equal(state?.drift, undefined, 'восстановленная запись удалена из drift')
  assert.equal(state?.stages.find(stage => stage.name === 'test-plan')?.status, 'done')
})

test('U8: отклонённая ручная сессия продолжает требовать показа', () => {
  const { root, id, runners, calls, submit } = fixture()
  assert.equal(submit().result, 'pending')
  writeFileSync(calls.plannotator[0].resultFile, JSON.stringify({ decision: 'dismissed' }))
  const dismissed = waitForDecision({ root, id, timeoutMs: 0, runners, now })
  assert.equal(dismissed.result, 'dismissed')
  assert.match((dismissed as { instruction?: string }).instruction ?? '', /стадия остаётся открытой/)

  config(root, { skipPlannotator: { spec: true } })
  const target = join(root, targetPath(readState(root, id)!, 'spec', now))
  assert.equal(submit().result, 'pending', 'смена конфига не превращает dismissed в принятие файла')
  assert.equal(existsSync(target), false)
  assert.equal(calls.plannotator.length, 2, 'стадия продолжает ручное согласование')
  assert.equal(calls.review.length, 1, 'вердикт прежней версии не перезапускается')
})

test('U9: при пропуске ревью открывается ручной показ', () => {
  const { root, calls, submit } = fixture()
  config(root, { skipDocReview: { spec: true } }, true)
  assert.equal(submit().result, 'pending')
  assert.equal(calls.review.length, 0)
  assert.equal(calls.plannotator.length, 1)
})

test('U10: невалидный черновик нельзя сохранить с обоими пропусками', () => {
  const { root, draft, calls, submit } = fixture()
  config(root, { skipDocReview: { spec: true }, skipPlannotator: { spec: true } })
  writeFileSync(draft, '')
  assert.equal(submit().result, 'blocked')
  assert.equal(calls.plannotator.length + calls.review.length, 0)
})

test('U11: пропуски тест-плана не применяются к спеке', () => {
  const { root, calls, submit } = fixture()
  config(root, { skipDocReview: { testPlan: true }, skipPlannotator: { testPlan: true } })
  assert.equal(submit().result, 'pending')
  assert.deepEqual(calls.review.map(({ type }) => type), ['design'])
  assert.equal(calls.plannotator.length, 1)
})

test('U12: wait обрабатывает замечания уже запущенного ревью', () => {
  const { root, id, runners, calls, submit } = fixture()
  runners.review.start = () => 'design-job'
  runners.review.wait = () => issues
  assert.equal(submit().result, 'pending')
  config(root, { skipDocReview: { spec: true }, skipPlannotator: { spec: true } })
  const result = waitForDecision({ root, id, timeoutMs: 0, runners, now })
  assert.equal(result.result, 'review-feedback')
  assert.equal(submit().result, 'approved')
  assert.equal(calls.plannotator.length, 0)
})

const tagged = (label: string, text: string) => `<!-- plan-review:${label} -->\n${text}\n<!-- plan-review:end -->\n`
const implementation = (text: string) => tagged('implementation', text)
const combinedPlan = implementation([
  '# План реализации',
  '> **For agentic workers:** Выполнить шаги.',
  '## Global Constraints',
  'Правило minimal-change обязательно.',
  '## Тест-кейсы',
  '**U1 · Поведение** [unit]',
  '### Task 1: Добавить поддержку',
  '**Test IDs:** U1',
].join('\n\n')) + tagged('tests', '- [ ] Написать тест.\n\n```ts\nconst testFixture = 1\n```')
  + implementation('- [ ] Изменить рабочий код.')

test('U13: автоматическое сохранение плана пишет полные байты черновика, а не выборку', () => {
  const root = tempRoot()
  const id = 'A2'
  begin(root, id)
  closeThrough(root, id, 'spec')
  expectOk(skipStage({ root, id, stage: 'test-plan', reason: 'combined: одна задача' }))
  seedRules(root)
  config(root, { skipDocReview: { plan: true }, skipPlannotator: { plan: true } })
  const draft = join(root, 'tmp', 'drafts', 'a2-plan.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, combinedPlan)

  const { runners, calls } = stubRunners({ review: [converged] })
  const response = submitDraft({ root, cwd: root, id, runners, now })
  assert.equal(response.result, 'approved')
  if (response.result !== 'approved') return
  // Global Constraints: «полный текст плана» — сохраняется исходный черновик целиком, с маркерами и блоками tests.
  assert.equal(readFileSync(resolve(root, response.target), 'utf8'), combinedPlan)
  assert.match(readFileSync(resolve(root, response.target), 'utf8'), /<!-- plan-review:tests -->/)
  assert.equal(response.plannotatorSkipped, true)
  assert.equal(response.docReviewSkipped, true)
  assert.equal(calls.plannotator.length, 0)
  assert.equal(calls.review.length, 0)
})

function exhaustedRoot() {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  config(root, { skipPlannotator: { spec: true } })
  const draft = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, spec)
  const { runners, calls } = stubRunners({ review: [issues, issues, { ...issues, iter: 3, atCap: true }] })
  const submit = () => submitDraft({ root, cwd: root, id: 'A2', runners, now })
  submit()
  submit()
  submit()
  return { root, draft, calls, submit }
}

test('U14: блок «Не сошлись» принимается только при совпадении хеша остального текста', () => {
  const changed = exhaustedRoot()
  writeFileSync(changed.draft, `${dispute}${spec}\n\nПосторонняя правка.`)
  assert.equal(changed.submit().result, 'blocked', 'хеш остального текста не совпал с проверенной версией')
  assert.equal(changed.calls.plannotator.length, 0)

  const unchanged = exhaustedRoot()
  writeFileSync(unchanged.draft, `${dispute}${spec}`)
  const response = unchanged.submit()
  assert.equal(response.result, 'approved', 'тот же блок к неизменённому телу закрывает стадию')
  assert.equal(unchanged.calls.review.length, 3, 'новое ревью не запускается')
  const state = readState(unchanged.root, 'A2')
  assert.equal(state?.stages.find(stage => stage.name === 'spec')?.status, 'done')
})

// Цикл с человеком: показ, замечания, правки — ревью не перезапускается; предложение повторного ревью — только после approved.
function humanLoopFixture(documents: object = {}) {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  const draft = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, spec)
  if (Object.keys(documents).length > 0) config(root, documents)
  const { runners, calls } = stubRunners({ review: [converged], result: { decision: 'annotated', feedback: 'Уточнить поведение' } })
  const submit = () => submitDraft({ root, cwd: root, id: 'A2', runners, now })
  const wait = () => waitForDecision({ root, id: 'A2', timeoutMs: 0, runners, now })
  return { root, draft, runners, calls, submit, wait }
}

test('U15: approved после замечаний человека содержит предложение повторного ревью', () => {
  const { draft, calls, submit, wait } = humanLoopFixture()
  assert.equal(submit().result, 'pending')
  assert.equal(wait().result, 'annotated')
  writeFileSync(draft, `${spec}\n\nУточнение границ.`)
  assert.equal(submit().result, 'pending')
  assert.equal(calls.review.length, 1, 'ревью в цикле с человеком не идёт')
  writeFileSync(calls.plannotator[1].resultFile, JSON.stringify({ decision: 'approved' }))

  const response = wait()
  assert.equal(response.result, 'approved')
  if (response.result !== 'approved') return
  assert.match(response.instruction ?? '', /на повторное ревью агентом/, 'текст менялся в цикле с человеком — предложение уместно')
  assert.equal(response.docReviewSkipped, undefined)
})

test('U16: пропуск ревью настройкой не порождает предложение повторного ревью', () => {
  const { draft, calls, submit, wait } = humanLoopFixture({ skipDocReview: { spec: true } })
  assert.equal(submit().result, 'pending')
  assert.equal(calls.review.length, 0)
  assert.equal(wait().result, 'annotated')
  writeFileSync(draft, `${spec}\n\nУточнение границ.`)
  assert.equal(submit().result, 'pending')
  writeFileSync(calls.plannotator[1].resultFile, JSON.stringify({ decision: 'approved' }))

  const response = wait()
  assert.equal(response.result, 'approved')
  if (response.result !== 'approved') return
  assert.equal(response.docReviewSkipped, true)
  assert.doesNotMatch(response.instruction ?? '', /на повторное ревью агентом/, 'агентское ревью не было — предложение по настройке не генерируют')
})

test('U17: approved без замечаний человека не содержит предложения', () => {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  const draft = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, spec)
  const { runners } = stubRunners({ review: [converged], result: { decision: 'approved' } })

  assert.equal(submitDraft({ root, cwd: root, id: 'A2', runners, now }).result, 'pending')
  const response = waitForDecision({ root, id: 'A2', timeoutMs: 0, runners, now })
  assert.equal(response.result, 'approved')
  if (response.result !== 'approved') return
  assert.equal(response.instruction, undefined, 'согласован тот же текст, что проверен ревью')
})
