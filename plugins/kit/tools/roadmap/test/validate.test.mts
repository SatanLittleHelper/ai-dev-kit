import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { readState } from '../src/state.mts'
import { statusOf } from '../src/status.mts'
import { validateRoadmaps } from '../src/validate.mts'
import { GITHUB, commitAll, ghPrs, hostRunner, pushAll, repoWithOrigin, roadmapMd, stateJson, stepLine, stepState, tempDir, write } from './support.mts'

const EST = '1–2д / agent: 0.5–1д'

function project(slug: string, lines: string[], steps?: ReturnType<typeof stepState>[], root = tempDir()): string {
  write(root, `docs/${slug}/2026-01-01-${slug}-roadmap.md`, roadmapMd(...lines))
  if (steps) write(root, `docs/${slug}/roadmap-state.json`, stateJson(steps, slug))
  return root
}

const A1 = (over = {}) => stepState('A1', over)

test('U10: корректный роадмап проходит без проблем', () => {
  const root = project('feat', [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, depends: ['A1'] })], [A1(), stepState('A2', { dependsOn: ['A1'] })])

  assert.deepEqual(validateRoadmaps(root, 'feat'), [])
})

test('U11: диапазон оценки с min больше max отклоняется', () => {
  const root = project('feat', [stepLine('A1', { est: '3–1д / agent: 0.5–1д' }), stepLine('A2', { est: '1–2д / agent: 1–0.5д' })], [stepState('A1', { estimate: { manual: { min: 3, max: 1 }, agent: { min: 0.5, max: 1 }, basis: 'initial', actualDays: null } }), stepState('A2', { estimate: { manual: { min: 1, max: 2 }, agent: { min: 1, max: 0.5 }, basis: 'initial', actualDays: null } })])

  const problems = validateRoadmaps(root, 'feat')

  assert.equal(problems.length, 2)
  assert.deepEqual(problems.map(p => [p.step, p.line]), [['A1', 5], ['A2', 6]])
  assert.match(problems[0].message, /manual/)
  assert.match(problems[1].message, /agent/)
})

test('U12: неверный синтаксис тегов отклоняется командой validate', () => {
  const root = project('feat', ['- [ ] A1 — Один (est: много / agent: мало)', '- [ ] A2 — Два (depends: )', '- [ ] A3 — Три (depends: A1 A2)'])

  const problems = validateRoadmaps(root, 'feat')

  assert.deepEqual(problems.filter(p => p.line !== undefined).map(p => [p.step, p.line]), [['A1', 5], ['A2', 6], ['A3', 7]])
})

test('U13: потолок шага с агентом: семь дней проходят, больше семи — нет', () => {
  const root = project('feat', [stepLine('A1', { est: '1–3д / agent: 1–7д' }), stepLine('A2', { est: '1–3д / agent: 1–7.5д' })], [stepState('A1', { estimate: { manual: { min: 1, max: 3 }, agent: { min: 1, max: 7 }, basis: 'initial', actualDays: null } }), stepState('A2', { estimate: { manual: { min: 1, max: 3 }, agent: { min: 1, max: 7.5 }, basis: 'initial', actualDays: null } })])

  const problems = validateRoadmaps(root, 'feat')

  assert.deepEqual(problems.map(p => [p.step, p.line]), [['A2', 6]])
  assert.match(problems[0].message, /превышает 7 дней/)
})

test('U14: повторяющийся идентификатор отклоняется', () => {
  const root = project('feat', [stepLine('A2', { est: EST }), stepLine('A2', { est: EST })], [stepState('A2')])

  const problems = validateRoadmaps(root, 'feat').filter(p => /повтор|дубл/i.test(p.message))

  assert.equal(problems.length, 1)
  assert.match(problems[0].message, /5/)
  assert.match(problems[0].message, /6/)
})

test('U15: идентификаторы markdown и состояния должны совпадать', () => {
  const root = project('feat', [stepLine('A1', { est: EST }), stepLine('A2', { est: EST })], [A1(), stepState('Z9')])

  const problems = validateRoadmaps(root, 'feat')

  assert.ok(problems.some(p => p.step === 'Z9'))
  assert.ok(problems.some(p => p.step === 'A2' && p.line === 6))
})

test('U16: чекбокс и статус closed связаны в обе стороны', () => {
  const root = project('feat', [stepLine('A1', { checked: true, est: EST }), stepLine('A2', { est: EST })], [A1({ status: 'implemented' }), stepState('A2', { status: 'closed' })])

  const problems = validateRoadmaps(root, 'feat')

  assert.deepEqual(problems.map(p => [p.step, p.line]).sort(), [['A1', 5], ['A2', 6]])
})

test('U17: теги est и depends сверяются с состоянием', () => {
  const root = project('feat', [stepLine('A1', { est: '2–3д / agent: 1–2д' }), stepLine('A2', { est: EST, depends: ['A1'] })], [A1(), stepState('A2', { dependsOn: [] })])

  const problems = validateRoadmaps(root, 'feat')

  assert.deepEqual(problems.map(p => [p.step, p.line]), [['A1', 5], ['A2', 6]])
  assert.match(problems[0].message, /est/)
  assert.match(problems[1].message, /depends/)
})

test('U18: зависимость от несуществующего шага отклоняется', () => {
  const root = project('feat', [stepLine('A1', { est: EST, depends: ['A9'] })], [A1({ dependsOn: ['A9'] })])

  const problems = validateRoadmaps(root, 'feat')

  assert.equal(problems.length, 1)
  assert.deepEqual([problems[0].step, problems[0].line], ['A1', 5])
  assert.match(problems[0].message, /A9/)
})




test('U22: состояние чужого роадмапа есть, шага нет — ссылка битая', () => {
  const root = project('feat', [stepLine('A1', { est: EST, depends: ['other:B7'] })], [A1({ dependsOn: ['other:B7'] })])
  project('other', [stepLine('B1', { est: EST })], [stepState('B1')], root)

  const problems = validateRoadmaps(root, 'feat')

  assert.equal(problems.length, 1)
  assert.deepEqual([problems[0].step, problems[0].line], ['A1', 5])
  assert.match(problems[0].message, /битая/)
  assert.match(problems[0].message, /other/)
})

test('U23 (U1): состояние с blockedBy проходит readState, validate и status, список сохранён', () => {
  const { work } = repoWithOrigin()
  project('feat', [stepLine('A1', { est: EST })], [A1({ blockedBy: ['analyst'] })], work)
  commitAll(work, 'init')
  pushAll(work)
  const parsed = readState(join(work, 'docs/feat/roadmap-state.json'))
  assert.ok(parsed.kind === 'ok')
  assert.deepEqual(parsed.state.steps[0]?.blockedBy, ['analyst'])
  assert.deepEqual(validateRoadmaps(work, 'feat'), [])
  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([]) }, GITHUB).run, env: {} })
  assert.ok(res.result === 'ok')
  assert.ok(res.roadmaps.find(r => r.slug === 'feat')?.steps.some(s => s.id === 'A1')) // роадмап не выброшен из-за неизвестного ключа
})

test('U25 (U20): неверный status называет шаг, значение и допустимые стадии', () => {
  const root = project('feat', [stepLine('B3', { est: EST })], [stepState('B3', { status: 'blocked' as never })])
  const result = readState(join(root, 'docs/feat/roadmap-state.json'))
  assert.ok(result.kind === 'error')
  assert.match(result.message, /шаг B3/)
  assert.match(result.message, /status/)
  assert.match(result.message, /"blocked"/)
  assert.match(result.message, /not-started, spec-drafted, spec-validated, plan-drafted, implemented, closed/)
})

test('U26 (U22): шаг без id диагностируется по позиции', () => {
  const root = project('feat', [stepLine('A1', { est: EST })], [stepState('A1'), stepState('A2'), { title: 1, ticket: 'TBD', status: 'not-started', dependsOn: [] } as never])
  const result = readState(join(root, 'docs/feat/roadmap-state.json'))
  assert.ok(result.kind === 'error')
  assert.match(result.message, /шаг 3/)
  assert.match(result.message, /id/)
})

for (const [name, over] of [
  ['U24 (U3): blockedBy строкой отклоняется с шагом и полем', { blockedBy: 'analyst' as never }],
  ['U27 (U4): нестроковый элемент массива отклоняется', { blockedBy: ['analyst', 305] as never }],
  ['U28 (U5): пустой элемент массива отклоняется', { blockedBy: ['analyst', '  '] }],
] as const) test(name, () => {
  const root = project('feat', [stepLine('A1', { est: EST })], [A1(over)])
  const result = readState(join(root, 'docs/feat/roadmap-state.json'))
  assert.ok(result.kind === 'error')
  assert.match(result.message, /шаг A1/)
  assert.match(result.message, /blockedBy/)
})

test('U29 (U19): blockedBy у закрытого шага — расхождение; пустой массив — нет', () => {
  const stale = project('feat', [stepLine('A1', { checked: true, est: EST })], [A1({ status: 'closed', blockedBy: ['analyst'] })])
  const problems = validateRoadmaps(stale, 'feat')
  assert.equal(problems.length, 1)
  assert.match(problems[0].message, /Закрытый шаг/)
  assert.match(problems[0].message, /blockedBy/)
  const empty = project('feat', [stepLine('A1', { checked: true, est: EST })], [A1({ status: 'closed', blockedBy: [] })])
  assert.deepEqual(validateRoadmaps(empty, 'feat'), [])
})

test('U30 (U21): больше пяти проблем — ровно первые пять со счётчиком', () => {
  const broken = Array.from({ length: 7 }, (_, i) => A1({ id: `A${i + 1}`, status: 'wip' as never }))
  const root = project('feat', [stepLine('A1', { est: EST })])
  write(root, 'docs/feat/roadmap-state.json', stateJson(broken, 'feat'))
  const result = readState(join(root, 'docs/feat/roadmap-state.json'))
  assert.ok(result.kind === 'error')
  assert.deepEqual(result.message.match(/шаг A\d+/g), ['шаг A1', 'шаг A2', 'шаг A3', 'шаг A4', 'шаг A5'])
  assert.match(result.message, /\(и ещё 2\)/)
})

