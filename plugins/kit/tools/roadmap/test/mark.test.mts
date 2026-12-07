import assert from 'node:assert/strict'
import { appendFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { markStep } from '../src/mark.mts'
import type { RoadmapState, StateStep } from '../src/types.mts'
import { read, roadmapMd, stateJson, stepLine, stepState, tempDir, write } from './support.mts'

const mdPath = 'docs/rm/2026-12-01-rm-roadmap.md'
const statePath = 'docs/rm/roadmap-state.json'
const table = "\n## Оценка\n\n| Показатель | Вручную | С агентом |\n|---|---|---|\n| Сумма по шагам | 2–5д | 2–4д |\n| Критический путь (depends) | 1–3д | 1–2д |\n| Осталось (незакрытые шаги) | 2–5д | 2–4д |\n"

function stepRepo(over: Partial<StateStep>): string {
  const root = tempDir()
  const agent = { min: 1, max: 2 }
  const estimate = (max: number): StateStep['estimate'] => ({ manual: { min: 1, max }, agent, basis: 'initial', actualDays: null })
  write(root, mdPath, roadmapMd(
    stepLine('B1', { checked: over.status === 'closed', est: '1–3д / agent: 1–2д' }),
    stepLine('B2', { est: '1–2д / agent: 1–2д' }),
  ) + table)
  write(root, statePath, stateJson([
    stepState('B1', { estimate: estimate(3), ...over }),
    stepState('B2', { stepFolder: 'docs/rm/steps/b2/', estimate: estimate(2) }),
  ], 'rm').replace('docs/rm/2026-01-01-rm-roadmap.md', mdPath))
  for (const name of ['design', 'a', 'b', 'tests']) {
    write(root, `docs/rm/steps/b1/2026-12-02-b1-${name}.md`, 'Документ B1\n')
  }
  write(root, 'docs/rm/steps/b1/2026-12-02-KEY-7-b1-tests.md', 'Тест-план B1\n')
  const other = write(root, 'docs/rm/steps/b2/2026-12-02-b2-design.md', 'Дизайн B2\n')
  symlinkSync(other, join(root, 'docs/rm/steps/b1/link.md'))
  return root
}

function stepOf(root: string, id: string): StateStep {
  const state: RoadmapState = JSON.parse(read(root, statePath))
  const step = state.steps.find(candidate => candidate.id === id)
  assert.ok(step)
  return step
}

const spec = 'docs/rm/steps/b1/2026-12-02-b1-design.md'

test('U17: повышение статуса с путями, черновой статус без пути, прежний путь без replace', () => {
  const root = stepRepo({})
  assert.equal(markStep(root, 'B1', { roadmap: 'rm', status: 'spec-validated', spec }).result, 'ok')
  const step = stepOf(root, 'B1')
  assert.notEqual((JSON.parse(read(root, statePath)) as RoadmapState).updatedAt, '2026-01-01T00:00:00.000Z')
  assert.deepEqual([step.status, step.specPath, step.stepFolder], ['spec-validated', spec, 'docs/rm/steps/b1/'])
  assert.equal(markStep(stepRepo({}), 'B1', { roadmap: 'rm', status: 'spec-drafted' }).result, 'ok')
  assert.equal(markStep(root, 'B1', { roadmap: 'rm', status: 'plan-drafted', spec }).result, 'ok')
})

test('U18: implemented и closed запрещены, понижения нет, повтор без записи', () => {
  const root = stepRepo({ status: 'plan-drafted' })
  for (const status of ['implemented', 'closed']) assert.equal(markStep(root, 'B1', { roadmap: 'rm', status: status as never }).result, 'blocked')
  const before = read(root, 'docs/rm/roadmap-state.json')
  assert.equal(markStep(root, 'B1', { roadmap: 'rm', status: 'spec-drafted' }).result, 'ok')
  assert.equal(stepOf(root, 'B1').status, 'plan-drafted')
  assert.equal(read(root, 'docs/rm/roadmap-state.json'), before)
  assert.equal(markStep(stepRepo({ status: 'closed' }), 'B1', { roadmap: 'rm', status: 'spec-drafted' }).result, 'blocked')
})

test('U19: границы путей', () => {
  const root = stepRepo({ stepFolder: 'docs/rm/steps/b1/' })
  for (const path of ['docs/rm/steps/b2/2026-12-02-b2-design.md', 'tmp/drafts/x.md', 'docs/rm/other.md', 'docs/rm/steps/b1/нет.md', 'docs/rm/steps/b1/link.md']) {
    assert.equal(markStep(root, 'B1', { roadmap: 'rm', status: 'spec-validated', spec: path }).result, 'blocked', path)
  }
  const unassigned = stepRepo({})
  assert.equal(markStep(unassigned, 'B1', { roadmap: 'rm', spec: 'docs/rm/steps/b2/2026-12-02-b2-design.md' }).result, 'blocked', 'папка уже занята B2')
  const both = markStep(unassigned, 'B1', { roadmap: 'rm', status: 'plan-drafted', spec, plan: 'docs/rm/steps/b2/2026-12-02-b2-design.md' })
  assert.equal(both.result, 'blocked')
  assert.equal(markStep(unassigned, 'B1', { roadmap: 'rm', status: 'spec-validated', spec }).result, 'ok', 'валидный путь в ту же команду принимается') // все документы обязаны лежать в одной папке шага
})

test('U20: замена пути требует replace', () => {
  const root = stepRepo({ status: 'plan-drafted', stepFolder: 'docs/rm/steps/b1/', planPath: 'docs/rm/steps/b1/2026-12-02-b1-a.md' })
  const other = 'docs/rm/steps/b1/2026-12-02-b1-b.md'
  assert.equal(markStep(root, 'B1', { roadmap: 'rm', status: 'plan-drafted', plan: other }).result, 'blocked')
  assert.equal(markStep(root, 'B1', { roadmap: 'rm', status: 'plan-drafted', plan: other, replace: true }).result, 'ok')
  assert.equal(stepOf(root, 'B1').planPath, other)
})

test('U21: clear test-plan снимает ссылку, для плана и спеки отказ', () => {
  const root = stepRepo({ status: 'plan-drafted', stepFolder: 'docs/rm/steps/b1/', testPlanPath: 'docs/rm/steps/b1/2026-12-02-KEY-7-b1-tests.md', planPath: 'docs/rm/steps/b1/2026-12-02-b1-a.md' })
  assert.equal(markStep(root, 'B1', { roadmap: 'rm', clear: 'test-plan' }).result, 'ok')
  assert.deepEqual([stepOf(root, 'B1').testPlanPath, stepOf(root, 'B1').status], [null, 'plan-drafted'])
  assert.equal(read(root, 'docs/rm/steps/b1/2026-12-02-KEY-7-b1-tests.md'), 'Тест-план B1\n')
  for (const clear of ['plan', 'spec']) assert.equal(markStep(root, 'B1', { roadmap: 'rm', clear: clear as never }).result, 'blocked')
})

test('U22: запись оценки пересчитывает теги и таблицу; неверная оценка отклоняется; статус без оценки Markdown не переписывает', () => {
  const root = stepRepo({ status: 'spec-drafted' })
  const markdown = read(root, 'docs/rm/2026-12-01-rm-roadmap.md')
  assert.equal(markStep(root, 'B1', { roadmap: 'rm', status: 'spec-validated', spec }).result, 'ok')
  assert.equal(read(root, 'docs/rm/2026-12-01-rm-roadmap.md'), markdown)

  assert.equal(markStep(root, 'B1', { roadmap: 'rm', manual: { min: 2, max: 3 }, agent: { min: 1, max: 2 }, basis: 'spec-validated' }).result, 'ok')
  assert.deepEqual([stepOf(root, 'B1').estimate?.manual.min, stepOf(root, 'B1').estimate?.basis], [2, 'spec-validated'])
  assert.match(read(root, 'docs/rm/2026-12-01-rm-roadmap.md'), /\(est: 2–3д \/ agent: 1–2д\)/)
  assert.match(read(root, 'docs/rm/2026-12-01-rm-roadmap.md'), /Сумма[^\n]*3–5д/) // B1 2–3д + B2 по умолчанию 1–2д

  for (const bad of [{ manual: { min: 3, max: 2 }, agent: { min: 1, max: 2 }, basis: 'initial' }, { manual: { min: 1, max: 2 }, basis: 'initial' }, { manual: { min: 1, max: 2 }, agent: { min: 1, max: 2 }, basis: 'левое' }]) {
    assert.equal(markStep(root, 'B1', { roadmap: 'rm', ...bad } as never).result, 'blocked')
  }
})

test('U23: расхождение файла между чтением и записью', () => {
  for (const file of ['docs/rm/roadmap-state.json', 'docs/rm/2026-12-01-rm-roadmap.md']) {
    const root = stepRepo({ status: 'spec-drafted' })
    const hooks = { beforeWrite: () => appendFileSync(join(root, file), ' ') }
    const result = markStep(root, 'B1', { roadmap: 'rm', status: 'spec-validated', spec, manual: { min: 2, max: 3 }, agent: { min: 1, max: 2 }, basis: 'spec-validated' }, hooks)
    assert.equal(result.result, 'blocked', file)
    assert.match(result.reason ?? '', /изменён другим процессом/)
  }

  // между первой записью (Markdown) и второй (JSON): чужая правка Markdown не затирается откатом, срыв второй записи сообщается
  const root = stepRepo({ status: 'spec-drafted' })
  const md = join(root, 'docs/rm/2026-12-01-rm-roadmap.md')
  let writes = 0
  const hooks = { beforeWrite: () => { writes += 1; if (writes === 2) { appendFileSync(md, '\nчужая правка'); appendFileSync(join(root, 'docs/rm/roadmap-state.json'), ' ') } } }
  const failed = markStep(root, 'B1', { roadmap: 'rm', manual: { min: 2, max: 3 }, agent: { min: 1, max: 2 }, basis: 'spec-validated' }, hooks)
  assert.equal(failed.result, 'blocked')
  assert.match(read(root, 'docs/rm/2026-12-01-rm-roadmap.md'), /чужая правка/)
  assert.match(failed.reason ?? '', /2026-12-01-rm-roadmap\.md/) // назван файл, требующий сверки
})

test('U24 (U12): --blocked-by режет пробелы и выбрасывает пустые элементы, шаг целый', () => {
  const root = stepRepo({})
  const before = stepOf(root, 'B1')
  assert.equal(markStep(root, 'B1', { roadmap: 'rm', blockedBy: ' analyst, , PR #305, ' }).result, 'ok')
  assert.deepEqual(stepOf(root, 'B1'), { ...before, blockedBy: ['analyst', 'PR #305'] })
})

test('U25 (U13): полностью пустое значение — отказ с примером источника', () => {
  const root = stepRepo({})
  const before = read(root, 'docs/rm/roadmap-state.json')
  const res = markStep(root, 'B1', { roadmap: 'rm', blockedBy: ' , ' })
  assert.equal(res.result, 'blocked')
  assert.match(res.result === 'blocked' ? res.reason ?? '' : '', /источник/)
  assert.match(res.result === 'blocked' ? res.reason ?? '' : '', /--blocked-by analyst/)
  assert.equal(read(root, 'docs/rm/roadmap-state.json'), before)
})

test('U26 (U14): --unblock очищает ожидание', () => {
  const root = stepRepo({ blockedBy: ['analyst'] })
  assert.equal(markStep(root, 'B1', { roadmap: 'rm', unblock: true }).result, 'ok')
  assert.deepEqual(stepOf(root, 'B1').blockedBy, [])
})

test('U27 (U16): --unblock на неотблокированном — ok, ожидание пусто, статус сохранён', () => {
  const root = stepRepo({ status: 'spec-drafted' })
  assert.equal(markStep(root, 'B1', { roadmap: 'rm', unblock: true }).result, 'ok')
  const step = stepOf(root, 'B1')
  assert.deepEqual([step.blockedBy ?? [], step.status], [[], 'spec-drafted'])
})

test('U28 (U15): --blocked-by и --unblock вместе — отказ про взаимоисключение', () => {
  const root = stepRepo({})
  const before = read(root, 'docs/rm/roadmap-state.json')
  const res = markStep(root, 'B1', { roadmap: 'rm', blockedBy: 'analyst', unblock: true })
  assert.equal(res.result, 'blocked')
  assert.match(res.result === 'blocked' ? res.reason ?? '' : '', /исключают друг друга/)
  assert.equal(read(root, 'docs/rm/roadmap-state.json'), before)
})
