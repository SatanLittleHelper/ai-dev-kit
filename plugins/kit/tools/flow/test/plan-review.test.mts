import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { skipStage } from '../src/flow.mts'
import { planReviewPath, savePlanDraft, selectPlanBlocks, writePlanReview, sameReviewedContent, renderFullPlanReview } from '../src/plan-review.mts'
import { recoverPlan } from '../src/recover-plan.mts'
import { readState, writeState } from '../src/store.mts'
import { restartStage } from '../src/restart.mts'
import { submitDraft } from '../src/submit.mts'
import { waitForDecision } from '../src/wait.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'
import { begin, closeThrough, expectOk, tempRoot } from './support.mts'

const tagged = (label: string, text: string) => `<!-- plan-review:${label} -->\n${text}\n<!-- plan-review:end -->\n`
const select = (markdown: string, ...labels: string[]) => selectPlanBlocks(markdown, labels).markdown
const implementation = (text: string) => tagged('implementation', text)

test('U1: выбирает метки без повторов в порядке документа', () => {
  const full = implementation('Первый') + tagged('tests', 'Второй') + implementation('Третий')
  assert.match(select(full, 'implementation'), /Первый\s+Третий/)
  assert.doesNotMatch(select(full, 'implementation'), /Второй/)
  const source = join(tempRoot(), 'plan.md')
  writeFileSync(source, full)
  const cli = fileURLToPath(new URL('../src/plan-review.mts', import.meta.url))
  const { path, reviewHash } = JSON.parse(execFileSync(process.execPath, [cli, 'prepare', source, 'tests', 'implementation', 'tests'], { encoding: 'utf8' }))
  assert.equal(readFileSync(path, 'utf8').replace(/^<!-- plan-review:generated -->\n/, ''), 'Первый\n\nВторой\n\nТретий\n')
  execFileSync(process.execPath, [cli, 'release', source, reviewHash, 'implementation', 'tests'])
  assert.equal(existsSync(path), false)
})

test('U2: сохраняет маркер внутри ограждённого примера и CRLF', () => {
  const content = ['100. Пример', '     ~~~~markdown', '     <!-- plan-review:end -->', '     ~~~', '     ~~~~'].join('\n')
  assert.equal(select(implementation(content).replaceAll('\n', '\r\n'), 'implementation'), content.replaceAll('\n', '\r\n') + '\r\n')
  assert.equal(select(implementation('    ~~~'), 'implementation'), '    ~~~\n')
  for (const listExample of ['- ~~~md\n  <!-- plan-review:end -->\n  ~~~', '- ~~~md\n  <!-- plan-review:end -->']) {
    assert.equal(select(implementation(listExample), 'implementation'), listExample + '\n')
  }
})

test('U3: сообщает об ошибке разметки или отсутствующей метке', () => {
  for (const [markdown, message] of [
    ['<!-- plan-review:implementation -->\n' + implementation('Вложенный'), /[Сс]трока 2/],
    ['<!-- plan-review:implementation -->\n', /[Сс]трока 1/],
    ['<!-- plan-review:end -->\n', /[Сс]трока 1/],
    ['<!-- plan-review:bad label -->\n', /[Сс]трока 1/],
    [implementation('Код') + 'Вне блока\n', /[Сс]трока 4/],
  ] as const) {
    assert.throws(() => select(markdown, 'implementation'), message)
  }
  assert.throws(() => select(implementation('Код'), 'implementation', 'unknown'), /unknown/)
})

test('U4: возвращает старый черновик без маркеров целиком', () => {
  const legacy = '# План\n\nШаг реализации.\n'
  assert.equal(select(legacy, 'implementation'), legacy)
})

const NOW = new Date(2026, 11, 1)
const REVIEW = { iter: 1, max: 3, verdict: 'NO_MAJOR_ISSUES', converged: true, blocking: 0, reportPath: 'review.md', atCap: false }
const TARGET = 'docs/superpowers/plans/2026-12-01-a1.md'

function planDraft() {
  const root = tempRoot()
  begin(root)
  closeThrough(root, 'A1', 'spec')
  expectOk(skipStage({ root, id: 'A1', stage: 'test-plan', reason: 'combined: одна задача' }))
  seedRules(root)
  const draft = join(root, 'tmp', 'drafts', 'a1-plan.md')
  mkdirSync(dirname(draft), { recursive: true })
  const content = implementation([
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
  writeFileSync(draft, content)
  const submit = (runners: ReturnType<typeof stubRunners>['runners']) => submitDraft({ root, cwd: root, id: 'A1', runners, now: NOW })
  const wait = () => waitForDecision({ root, id: 'A1', timeoutMs: 0 })
  return { root, draft, content, submit, wait }
}

test('U5: показывает выборку на стабильном пути и сохраняет полный план', () => {
  const { root, draft, content, submit, wait } = planDraft()
  const first = stubRunners({ review: [REVIEW], result: { decision: 'annotated', feedback: 'Уточнить рабочий код' } })
  assert.equal(submit(first.runners).result, 'pending')
  assert.equal(first.calls.review[0].draft, draft)
  const shown = first.calls.plannotator[0].draft
  assert.notEqual(shown, draft)
  assert.match(readFileSync(shown, 'utf8'), /Тест-кейсы/)
  assert.doesNotMatch(readFileSync(shown, 'utf8'), /testFixture/)
  assert.equal(wait().result, 'annotated')

  const updated = content.replace('Изменить рабочий код.', 'Добавить рабочий код.').replace('testFixture = 1', 'testFixture = 2')
  writeFileSync(draft, updated)
  const second = stubRunners({ result: { decision: 'approved' } })
  assert.equal(submit(second.runners).result, 'pending')
  assert.equal(second.calls.review.length, 0, 'в цикле с человеком ревью не перезапускается')
  assert.equal(second.calls.plannotator[0].draft, shown)
  assert.match(readFileSync(shown, 'utf8'), /Добавить рабочий код/)
  assert.equal(wait().result, 'approved')
  assert.equal(readFileSync(join(root, TARGET), 'utf8'), updated)
  assert.equal(existsSync(shown), false)
})

test('U6: отклоняет Approve, если изменился скрытый блок полного плана', () => {
  const { root, draft, content, submit, wait } = planDraft()
  const { runners } = stubRunners({ review: [REVIEW], result: { decision: 'approved' } })
  assert.equal(submit(runners).result, 'pending')
  writeFileSync(draft, content.replace('testFixture = 1', 'testFixture = 2'))
  const outcome = wait()
  assert.equal(outcome.result, 'blocked')
  if (outcome.result === 'blocked') assert.match(outcome.reason, /изменён после показа/)
  assert.equal(existsSync(join(root, TARGET)), false)
})

test('U7: не заменяет посторонний файл или оригинал по символьной ссылке', () => {
  const draft = join(tempRoot(), 'plan.md')
  const view = planReviewPath(draft)
  const source = implementation('Рабочий код')
  writeFileSync(draft, source)
  writeFileSync(view, 'Посторонний файл')
  assert.throws(() => writePlanReview(draft, ['implementation']), /занят/)
  assert.equal(readFileSync(view, 'utf8'), 'Посторонний файл')
  assert.equal(readFileSync(draft, 'utf8'), source)

  const alias = join(tempRoot(), 'alias.md')
  const aliasView = planReviewPath(alias)
  writeFileSync(aliasView, source)
  symlinkSync(aliasView, alias)
  assert.throws(() => writePlanReview(alias, ['implementation']), /совпадает/)
  assert.equal(readFileSync(aliasView, 'utf8'), source)
})

test('U8: сохраняет ровно тот полный документ, хеш которого был получен при показе', () => {
  const root = tempRoot()
  const draft = join(root, 'plan.md')
  const target = join(root, 'docs', 'approved.md')
  const original = implementation('Изменение') + tagged('tests', 'Тестовый код')
  writeFileSync(draft, original)
  const { draftHash, reviewHash } = writePlanReview(draft, ['implementation'])
  writeFileSync(draft, original.replace('Тестовый код', 'Новый тестовый код'))
  assert.throws(() => savePlanDraft(draft, target, draftHash, reviewHash), /изменён после показа/)
  assert.equal(existsSync(target), false)
  writeFileSync(draft, original)
  savePlanDraft(draft, target, draftHash, reviewHash)
  assert.equal(readFileSync(target, 'utf8'), original)
})

test('U9: показывает заголовок «Не сошлись» внутри первого блока реализации', () => {
  const { draft, content, submit } = planDraft()
  const atCap = stubRunners({ review: [{ ...REVIEW, iter: 3, atCap: true, converged: false, verdict: 'ISSUES_REMAIN' }] })
  assert.equal(submit(atCap.runners).result, 'review-feedback')
  const note = '## Не сошлись\n\nСуть разногласий.\n<!-- plan-review-disagreement:end -->\n'
  const withNote = content.replace('# План реализации', note + '# План реализации')
  writeFileSync(draft, withNote)
  assert.equal(submit(atCap.runners).result, 'pending')
  assert.match(readFileSync(atCap.calls.plannotator[0].draft, 'utf8'), /^## Не сошлись$/m)

  const changed = planDraft()
  const limited = stubRunners({ review: [{ ...REVIEW, iter: 3, atCap: true, converged: false, verdict: 'ISSUES_REMAIN' }] })
  assert.equal(changed.submit(limited.runners).result, 'review-feedback')
  writeFileSync(changed.draft, withNote.replace('testFixture = 1', 'testFixture = 2'))
  assert.equal(changed.submit(limited.runners).result, 'blocked')
  assert.equal(limited.calls.plannotator.length, 0)
})

test('U10: выборки имеют разные пути, подмена открытой копии блокирует Approve', () => {
  const { root, draft, submit, wait } = planDraft()
  const { runners, calls } = stubRunners({ review: [REVIEW], result: { decision: 'approved' } })
  assert.equal(submit(runners).result, 'pending')
  const view = calls.plannotator[0].draft
  const alternate = writePlanReview(draft, ['tests'])
  assert.notEqual(alternate.path, view)
  assert.throws(() => writePlanReview(draft, ['implementation']), /занят/)
  const changedView = readFileSync(alternate.path)
  writeFileSync(view, changedView)
  assert.equal(wait().result, 'blocked')
  assert.equal(existsSync(join(root, TARGET)), false)
  const [backup] = readdirSync(dirname(view)).filter(name => name.startsWith('a1-plan.md.review.md.changed-'))
  assert.ok(backup)
  assert.deepEqual(readFileSync(join(dirname(view), backup)), changedView)

  const second = stubRunners({ result: { decision: 'approved' } })
  assert.equal(submit(second.runners).result, 'pending')
  assert.equal(second.calls.plannotator[0].draft, view)
  assert.doesNotMatch(readFileSync(view, 'utf8'), /testFixture/)
  assert.equal(wait().result, 'approved')
  assert.match(readFileSync(join(root, TARGET), 'utf8'), /testFixture/)
})

test('после restart повторный показ открывает тот же путь и ждёт нового Approve', () => {
  const { root, draft, content, submit, wait } = planDraft()
  const first = stubRunners({ review: [REVIEW], result: { decision: 'approved' } })
  assert.equal(submit(first.runners).result, 'pending')
  const shown = first.calls.plannotator[0].draft

  expectOk(restartStage({ root, id: 'A1', stage: 'plan', reason: 'обновить реализацию', now: NOW }))
  const updated = content.replace('Изменить рабочий код.', 'Обновить рабочий код.')
  writeFileSync(draft, updated)
  const second = stubRunners({ review: [REVIEW] })
  assert.equal(submit(second.runners).result, 'pending')
  assert.equal(second.calls.plannotator[0].draft, shown)
  assert.equal(wait().result, 'pending')
  writeFileSync(second.calls.plannotator[0].resultFile, JSON.stringify({ decision: 'approved' }))
  assert.equal(wait().result, 'approved')
  assert.equal(readFileSync(join(root, TARGET), 'utf8'), updated)
})

test('U11: прерванный finish возобновляется; новая версия после схождения идёт на показ без ре-ревью', () => {
  const { draft, content, submit } = planDraft()
  const first = stubRunners({ review: [REVIEW] })
  first.runners.review.finish = () => { throw new Error('Ревью прервано') }
  assert.throws(() => submit(first.runners), /Ревью прервано/)
  writeFileSync(draft, content.replace('testFixture = 1', 'testFixture = 2'))

  const resumed = stubRunners()
  assert.equal(submit(resumed.runners).result, 'blocked')   // возобновлённый finish проверил СТАРУЮ версию → расхождение хеша
  assert.equal(resumed.calls.plannotator.length, 0)
  const next = stubRunners({ review: [REVIEW] })
  assert.equal(submit(next.runners).result, 'pending')      // ревью уже сошлось (done) → ре-ревью не перезапускается
  assert.equal(next.calls.review.length, 0, 'после первого схождения док-ревью не перезапускается')
  assert.equal(next.calls.plannotator.length, 1, 'актуальная версия идёт на новый показ')
})

const NOTE = '## Не сошлись\n\nЗамечание ревью.\n<!-- plan-review-disagreement:end -->\n'
const withNote = (text: string) => text.replace(/^(<!-- plan-review:implementation -->\n)/, `$1${NOTE}`)
const atCapReview = { ...REVIEW, iter: 3, atCap: true, converged: false, verdict: 'ISSUES_REMAIN' }

test('U15: полный показ содержит выбранные и исключённые части с отмеченными границами', () => {
  const plan = implementation('Видимое решение') + tagged('tests', 'Ранее скрытый тест')
  const shown = renderFullPlanReview(plan)
  assert.match(shown, /Видимое решение/)
  assert.match(shown, /Ранее скрытый тест/)
  assert.match(shown, /область «implementation»: выбрана/)
  assert.match(shown, /область «tests»: исключена/)
  assert.doesNotMatch(shown, /<!-- plan-review:/)
  assert.throws(() => renderFullPlanReview('<!-- plan-review:tests -->\nНет конца\n'), /не закрыт/)
})

test('U16: изменение содержания не выдаётся за исправление маркеров', () => {
  const original = implementation('Первая строка\n```ts\nconst value = 1\n```\nПоследняя строка')
  const changedMarkup = tagged('tests', 'Первая строка\n```ts\nconst value = 1\n```\nПоследняя строка')
  assert.equal(sameReviewedContent(original, changedMarkup), true)
  for (const changed of [
    changedMarkup.replace('Первая', 'Другая'),
    changedMarkup.replace('value = 1', 'value = 2'),
    changedMarkup.replace('Последняя строка', 'Последняя  строка'),
    tagged('tests', 'Последняя строка\n```ts\nconst value = 1\n```\nПервая строка'),
  ]) assert.equal(sameReviewedContent(original, changed), false)
  const fenced = implementation('```md\n<!-- plan-review:tests -->\n```')
  assert.equal(sameReviewedContent(fenced, fenced.replace('implementation', 'tests')), true)
  assert.equal(sameReviewedContent(fenced, fenced.replace('\n<!-- plan-review:tests -->', '')), false)
})

test('U17: исправленные границы показываются человеку целиком даже при skipPlannotator', () => {
  const { root, draft, content, submit } = planDraft()
  const atCap = stubRunners({ review: [atCapReview] })
  assert.equal(submit(atCap.runners).result, 'review-feedback')
  const changed = withNote(content.replace('<!-- plan-review:tests -->', '<!-- plan-review:implementation -->'))
  assert.doesNotThrow(() => selectPlanBlocks(changed, ['implementation']))
  writeFileSync(draft, changed)
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, '.claude', 'dev-conventions.json'), JSON.stringify({ documents: { skipPlannotator: { plan: true } } }))
  const next = stubRunners()
  assert.equal(submit(next.runners).result, 'pending')
  assert.equal(next.calls.review.length, 0)
  const shown = readFileSync(next.calls.plannotator[0].draft, 'utf8')
  assert.match(shown, /testFixture/)
  assert.match(shown, /Показан полный план/)
  assert.match(shown, /Замечание ревью/)
})

test('U18: правка содержания после исчерпания ревью блокируется, без снимка сравнение невозможно', () => {
  const { root, draft, content, submit } = planDraft()
  const atCap = stubRunners({ review: [atCapReview] })
  assert.equal(submit(atCap.runners).result, 'review-feedback')
  const body = withNote(content.replace('<!-- plan-review:tests -->', '<!-- plan-review:implementation -->'))
  writeFileSync(draft, body.replace('testFixture = 1', 'testFixture = 2'))
  const changed = stubRunners()
  assert.equal(submit(changed.runners).result, 'blocked')
  assert.equal(changed.calls.plannotator.length, 0)

  rmSync(join(root, 'tmp', 'flow', 'A1'), { recursive: true, force: true })
  writeFileSync(draft, body)
  const noSnapshot = stubRunners()
  assert.equal(submit(noSnapshot.runners).result, 'blocked')
  assert.equal(noSnapshot.calls.plannotator.length, 0)
  assert.equal(readState(root, 'A1')?.reviews?.plan?.status, 'exhausted')
})

test('U19: план с неверной разметкой восстанавливается по хешу и показывается без нового ревью', () => {
  const { root, draft, content, submit } = planDraft()
  const reviewed = '<!-- plan-review:implementation -->\n' + content
  writeFileSync(draft, withNote(reviewed))
  const state = readState(root, 'A1')!
  state.reviews = { plan: { status: 'exhausted', draft, draftHash: createHash('sha256').update(reviewed).digest('hex') } }
  writeState(root, state)
  expectOk(recoverPlan({ root, id: 'A1' }))
  const before = readState(root, 'A1')
  writeFileSync(draft, withNote(content))
  const next = stubRunners()
  assert.equal(submit(next.runners).result, 'pending')
  assert.equal(next.calls.review.length, 0)
  assert.match(readFileSync(next.calls.plannotator[0].draft, 'utf8'), /testFixture/)
  assert.deepEqual(readState(root, 'A1')?.reviews, before?.reviews)
  assert.deepEqual(readState(root, 'A1')?.history, before?.history)
})

test('approved на полной копии сохраняет весь исправленный план', () => {
  const { root, draft, content, submit, wait } = planDraft()
  assert.equal(submit(stubRunners({ review: [atCapReview] }).runners).result, 'review-feedback')
  const fixed = withNote(content.replace('<!-- plan-review:tests -->', '<!-- plan-review:implementation -->'))
  writeFileSync(draft, fixed)
  assert.equal(submit(stubRunners({ result: { decision: 'approved' } }).runners).result, 'pending')
  assert.equal(wait().result, 'approved')
  assert.equal(readFileSync(join(root, TARGET), 'utf8'), fixed)
})

test('неразмеченный план с разделом «Не сошлись» показывается целиком', () => {
  const plan = '<!-- plan-review:disagreement -->\n## Не сошлись\n\nПозиции сторон.\n<!-- plan-review-disagreement:end -->\n# План\n\n### Task 1: Работа\n\nТекст.\n'

  assert.deepEqual(selectPlanBlocks(plan, ['implementation']), { markdown: plan, shortened: false })
})
