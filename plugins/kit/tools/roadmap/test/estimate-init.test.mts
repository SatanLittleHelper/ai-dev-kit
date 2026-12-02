import assert from 'node:assert/strict'
import { test } from 'node:test'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { computeTotals, estimateRoadmaps } from '../src/estimate.mts'
import { initRoadmap } from '../src/init.mts'
import { validateRoadmaps } from '../src/validate.mts'
import type { StateStep } from '../src/types.mts'
import { read, roadmapMd, stateJson, stepLine, stepState, tempDir, write } from './support.mts'

const fixture = (name: string): string => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))
const est = (m: [number, number], a: [number, number]): StateStep['estimate'] => ({ manual: { min: m[0], max: m[1] }, agent: { min: a[0], max: a[1] }, basis: 'initial', actualDays: null })
const TABLE = '\n## Оценка\n\n| Показатель | Вручную | С агентом |\n|---|---|---|\n| Сумма по шагам | 0–0д | 0–0д |\n| Критический путь | 0–0д | 0–0д |\n| Осталось | 0–0д | 0–0д |\n\nПояснение после таблицы.\n'

const ROADMAP_LINES = [stepLine('A1', { est: '1–2д / agent: 0.5–1д' }), stepLine('A2', { checked: true, est: '2–3д / agent: 1–1.5д' }), stepLine('A3', { est: '0.5–1д / agent: 0.25–0.5д', depends: ['A1'] })]

test('U24: init создаёт состояние из чек-листа', () => {
  const root = tempDir()
  write(root, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd(...ROADMAP_LINES) + TABLE)

  const response = initRoadmap(root, 'feat', { now: () => new Date('2026-12-02T10:00:00.000Z') })

  assert.equal(response.result, 'ok')
  assert.ok(existsSync(join(root, 'docs/feat/roadmap-state.json')), 'init создаёт файл состояния')
  const state = JSON.parse(read(root, 'docs/feat/roadmap-state.json'))
  assert.deepEqual(state.steps.map((s: StateStep) => [s.id, s.status, s.dependsOn]), [['A1', 'not-started', []], ['A2', 'closed', []], ['A3', 'not-started', ['A1']]])
  assert.deepEqual(state.steps[0].estimate, { manual: { min: 1, max: 2 }, agent: { min: 0.5, max: 1 }, basis: 'initial', actualDays: null })
  assert.deepEqual([state.steps[0].stepFolder, state.steps[0].specPath, state.steps[0].testPlanPath, state.steps[0].planPath], [null, null, null, null])
  assert.equal(state.updatedAt, '2026-12-02T10:00:00.000Z')
  assert.equal(state.feature, 'feat')
})

test('U25: созданное состояние проходит validate и заполняет оценку', () => {
  const root = tempDir()
  write(root, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd(...ROADMAP_LINES) + TABLE)

  const response = initRoadmap(root, 'feat')

  assert.equal(response.result, 'ok')
  const table = read(root, 'docs/feat/2026-01-01-feat-roadmap.md')
  assert.match(table, /\| Сумма по шагам \| 3\.5–6д \| 1\.75–3д \|/)
  assert.match(table, /\| Осталось \| 1\.5–3д \| 0\.75–1\.5д \|/)
  assert.ok(table.endsWith('Пояснение после таблицы.\n'))
  assert.deepEqual(validateRoadmaps(root, 'feat'), [])
})

test('U26: повторный init ничего не перезаписывает', () => {
  const root = tempDir()
  write(root, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd(...ROADMAP_LINES))
  write(root, 'docs/feat/roadmap-state.json', '{"ручная правка": true}\n')

  const response = initRoadmap(root, 'feat')

  assert.equal(response.result, 'blocked')
  assert.equal(read(root, 'docs/feat/roadmap-state.json'), '{"ручная правка": true}\n')
})

test('U27: сумма и остаток считаются как сумма диапазонов', () => {
  const totals = computeTotals([stepState('A', { estimate: est([1, 2], [0.5, 1]) }), stepState('B', { status: 'closed', estimate: est([2, 3], [1, 1.5]) }), stepState('C', { estimate: est([0.5, 1], [0.25, 0.5]) })])

  assert.deepEqual(totals.sum, { manual: { min: 3.5, max: 6 }, agent: { min: 1.75, max: 3 } })
  assert.deepEqual(totals.remaining, { manual: { min: 1.5, max: 3 }, agent: { min: 0.75, max: 1.5 } })
})

test('U28: критический путь — цепочка зависимостей с наибольшей суммой max', () => {
  const chain = (d: [number, number]) => [stepState('A', { estimate: est([1, 2], [0.5, 1]) }), stepState('B', { dependsOn: ['A'], estimate: est([1, 2], [0.5, 1]) }), stepState('C', { dependsOn: ['B'], estimate: est([1, 2], [0.5, 1]) }), stepState('D', { estimate: est(d, [d[0] / 2, d[1] / 2]) })]
  const TABLE28 = '\n## Оценка\n\n| Показатель | Вручную | С агентом |\n|---|---|---|\n| Сумма по шагам | 0–0д | 0–0д |\n| Критический путь | 0–0д | 0–0д |\n| Осталось | 0–0д | 0–0д |\n'

  const first = computeTotals(chain([4, 4]))
  const second = computeTotals(chain([2, 7]))

  assert.deepEqual(first.critical.chain, ['A', 'B', 'C'])
  assert.deepEqual(first.critical.total, { manual: { min: 3, max: 6 }, agent: { min: 1.5, max: 3 } })
  assert.deepEqual(second.critical.chain, ['D'])
  assert.deepEqual(second.critical.total, { manual: { min: 2, max: 7 }, agent: { min: 1, max: 3.5 } })
  for (const [d, row, name] of [[[4, 4], '| Критический путь | 3–6д | 1.5–3д |', 'A,B,C'], [[2, 7], '| Критический путь | 2–7д | 1–3.5д |', 'D']] as const) {
    const root = tempDir()
    write(root, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd(stepLine('A', { est: '1–2д / agent: 0.5–1д' }), stepLine('B', { est: '1–2д / agent: 0.5–1д', depends: ['A'] }), stepLine('C', { est: '1–2д / agent: 0.5–1д', depends: ['B'] }), stepLine('D', { est: `${d[0]}–${d[1]}д / agent: ${d[0] / 2}–${d[1] / 2}д` })) + TABLE28)
    write(root, 'docs/feat/roadmap-state.json', stateJson(chain([d[0], d[1]])))

    const outcome = estimateRoadmaps(root, { slug: 'feat' })

    assert.equal(outcome.result, 'ok')
    assert.equal(outcome.result === 'ok' && outcome.roadmaps[0].critical.chain.join(','), name)
    assert.ok(read(root, 'docs/feat/2026-01-01-feat-roadmap.md').includes(row), `таблица содержит ${row}`)
  }
})

test('U29: межроадмапные зависимости исключены из критического пути', () => {
  const totals = computeTotals([stepState('A1', { estimate: est([1, 2], [1, 1]) }), stepState('B', { dependsOn: ['other:B1', 'A1'], estimate: est([1, 2], [1, 1]) })])

  assert.deepEqual(totals.critical.chain, ['A1', 'B'])
})

test('U30: estimate правит только числовые ячейки строк по началу подписи', () => {
  const root = tempDir()
  const md = roadmapMd(stepLine('A1', { est: '1–2д / agent: 0.5–1д' }), stepLine('A2', { checked: true, est: '2–2д / agent: 1–1д' }), stepLine('A3', { est: '0.5–1д / agent: 0.25–0.5д', depends: ['A1'] })) + '\n## Оценка\n\n| Показатель | Вручную | С агентом |\n|---|---|---|\n| Сумма по шагам | 1–1д | 1–1д |\n| Критический путь по зависимостям | 1–1д | 1–1д |\n| Осталось (незакрытые шаги) | 1–1д | 1–1д |\n\nКритический путь: A1 → A3. Текст не трогать.\n'
  write(root, 'docs/feat/2026-01-01-feat-roadmap.md', md)
  write(root, 'docs/feat/roadmap-state.json', stateJson([stepState('A1', { estimate: est([1, 2], [0.5, 1]) }), stepState('A2', { status: 'closed', estimate: est([2, 2], [1, 1]) }), stepState('A3', { dependsOn: ['A1'], estimate: est([0.5, 1], [0.25, 0.5]) })]))

  const outcome = estimateRoadmaps(root, { slug: 'feat' })

  assert.equal(outcome.result, 'ok')
  const expected = md
    .replace('| Сумма по шагам | 1–1д | 1–1д |', '| Сумма по шагам | 3.5–5д | 1.75–2.5д |')
    .replace('| Критический путь по зависимостям | 1–1д | 1–1д |', '| Критический путь по зависимостям | 1.5–3д | 0.75–1.5д |')
    .replace('| Осталось (незакрытые шаги) | 1–1д | 1–1д |', '| Осталось (незакрытые шаги) | 1.5–3д | 0.75–1.5д |')
  assert.equal(read(root, 'docs/feat/2026-01-01-feat-roadmap.md'), expected)
})

test('U31: estimate воспроизводит таблицы существующих роадмапов без изменений', () => {
  for (const name of ['roadmap-tool', 'kit-usability']) {
    const root = tempDir()
    mkdirSync(join(root, 'docs', name), { recursive: true })
    copyFileSync(fixture(`${name}/roadmap.md`), join(root, 'docs', name, `2026-01-01-${name}-roadmap.md`))
    copyFileSync(fixture(`${name}/state.json`), join(root, 'docs', name, 'roadmap-state.json'))
    const before = readFileSync(fixture(`${name}/roadmap.md`), 'utf8')

    const outcome = estimateRoadmaps(root, { slug: name })

    assert.equal(outcome.result, 'ok', name)
    assert.deepEqual(outcome.roadmaps.map(({ slug, changed }) => [slug, changed]), [[name, false]])
    assert.equal(read(root, `docs/${name}/2026-01-01-${name}-roadmap.md`), before, name)
  }
})

test('U32: тег est у шага приводится к состоянию', () => {
  const root = tempDir()
  write(root, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd(stepLine('A1', { est: '1–2д / agent: 0.5–1д' }), stepLine('A2', { est: '1–2д / agent: 0.5–1д' })))
  write(root, 'docs/feat/roadmap-state.json', stateJson([stepState('A1', { estimate: est([2, 4], [1, 2]) }), stepState('A2', { estimate: est([1, 2], [0.5, 1]) })]))

  estimateRoadmaps(root, { slug: 'feat' })

  const lines = read(root, 'docs/feat/2026-01-01-feat-roadmap.md').split('\n')
  assert.equal(lines[4], '- [ ] A1 — A1 (Jira: TBD) (est: 2–4д / agent: 1–2д)')
  assert.equal(lines[5], '- [ ] A2 — A2 (Jira: TBD) (est: 1–2д / agent: 0.5–1д)')
})

test('U33: одна правка диапазона меняет ровно нужные ячейки и тег', () => {
  const root = tempDir()
  const before = roadmapMd(stepLine('A', { checked: true, est: '1–2д / agent: 0.5–1д' }), stepLine('B', { est: '2–3д / agent: 1–1.5д', depends: ['A'] }), stepLine('C', { est: '1–1д / agent: 0.5–0.5д' })) + '\n## Оценка\n\n| Показатель | Вручную | С агентом |\n|---|---|---|\n| Сумма по шагам | 4–6д | 2–3д |\n| Критический путь | 3–5д | 1.5–2.5д |\n| Осталось | 3–4д | 1.5–2д |\n'
  write(root, 'docs/feat/2026-01-01-feat-roadmap.md', before)
  write(root, 'docs/feat/roadmap-state.json', stateJson([stepState('A', { status: 'closed', estimate: est([1, 2], [0.5, 1]) }), stepState('B', { dependsOn: ['A'], estimate: est([2, 5], [1, 2.5]) }), stepState('C', { estimate: est([1, 1], [0.5, 0.5]) })]))

  estimateRoadmaps(root, { slug: 'feat' })

  const after = read(root, 'docs/feat/2026-01-01-feat-roadmap.md')
  assert.equal(after, before.replace('(est: 2–3д / agent: 1–1.5д)', '(est: 2–5д / agent: 1–2.5д)').replace('| Сумма по шагам | 4–6д | 2–3д |', '| Сумма по шагам | 4–8д | 2–4д |').replace('| Критический путь | 3–5д | 1.5–2.5д |', '| Критический путь | 3–7д | 1.5–3.5д |').replace('| Осталось | 3–4д | 1.5–2д |', '| Осталось | 3–6д | 1.5–3д |'))
})

test('U34: флаг --check сообщает расхождения и ничего не пишет', () => {
  const stale = tempDir()
  const md = roadmapMd(stepLine('A1', { est: '1–2д / agent: 0.5–1д' })) + '\n## Оценка\n\n| Показатель | Вручную | С агентом |\n|---|---|---|\n| Сумма по шагам | 9–9д | 1–1д |\n| Критический путь | 1–2д | 0.5–1д |\n| Осталось | 1–2д | 0.5–1д |\n'
  write(stale, 'docs/feat/2026-01-01-feat-roadmap.md', md)
  write(stale, 'docs/feat/roadmap-state.json', stateJson([stepState('A1')]))
  const tagOnly = tempDir()
  write(tagOnly, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd(stepLine('A1', { est: '5–6д / agent: 1–2д' })))
  write(tagOnly, 'docs/feat/roadmap-state.json', stateJson([stepState('A1')]))

  const first = estimateRoadmaps(stale, { slug: 'feat', check: true })
  const second = estimateRoadmaps(tagOnly, { slug: 'feat', check: true })

  assert.equal(first.result, 'blocked')
  assert.ok(first.result === 'blocked' && first.problems?.some(p => /Сумма/.test(p.message)))
  assert.equal(second.result, 'blocked')
  assert.ok(second.result === 'blocked' && second.problems?.some(p => p.step === 'A1' && p.line === 5))
  assert.equal(read(stale, 'docs/feat/2026-01-01-feat-roadmap.md'), md)
  assert.match(read(tagOnly, 'docs/feat/2026-01-01-feat-roadmap.md'), /5–6д/)
})
