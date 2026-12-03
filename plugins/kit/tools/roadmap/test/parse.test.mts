import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseRoadmap } from '../src/parse.mts'
import { readState } from '../src/state.mts'
import { stateJson, stepState, tempDir, write } from './support.mts'

const fixture = (name: string): string => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))
const ids = (markdown: string): string[] => parseRoadmap(markdown).steps.map(step => step.id)

test('U1: плоский список «## Задачи» разбирается полностью', () => {
  const md = '# Р\n\n## Задачи\n\n- [x] A1 — Первый (Jira: ABC-1) (est: 1–2д / agent: 0.5–1д)\n  - Объём: текст\n- [ ] A2 — Второй (Jira: TBD) (est: 2–3д / agent: 1–1.5д) (depends: A1)\n- [ ] A3 — Третий (Jira: TBD) (depends: A1, A2)\n'

  const { steps, problems } = parseRoadmap(md)

  assert.deepEqual(problems, [])
  assert.deepEqual(steps.map(s => [s.id, s.title, s.checked, s.ticket, s.dependsOn]), [['A1', 'Первый', true, 'ABC-1', []], ['A2', 'Второй', false, 'TBD', ['A1']], ['A3', 'Третий', false, 'TBD', ['A1', 'A2']]])
  assert.deepEqual(steps[1].estimate, { manual: { min: 2, max: 3 }, agent: { min: 1, max: 1.5 } })
  assert.deepEqual(steps.map(s => s.line), [5, 7, 8])
})

test('U2: двухуровневая форма «## Шаги» разбирается', () => {
  const md = '## Шаги\n\n### Шаг A — первый\n- [ ] A1 — Один (Jira: TBD)\n\n### Шаг B — второй\n- [ ] B1 — Два (Jira: TBD) (depends: A1)\n'

  assert.deepEqual(ids(md), ['A1', 'B1'])
})

test('U3: идентификатор берётся из начала строки в любом из видов', () => {
  const md = '## Задачи\n\n- [ ] A1 — Один\n- [ ] 1.1b — [backend] Два (depends: A1)\n- [ ] ACD-59 название без тире\n'

  assert.deepEqual(ids(md), ['A1', '1.1b', 'ACD-59'])
})

test('U4: вложенные строки не считаются шагами', () => {
  const md = '## Контекст\n\n- [ ] Z1 — вне раздела задач\n\n## Задачи\n\n- [ ] A1 — Один (Jira: TBD)\n  - [ ] B9 — вложенное (depends: Z1)\n  - Объём: (est: 1–2д / agent: 1–2д) в тексте\n- [ ] A2 — Два (Jira: TBD)\n\n## Сквозные риски\n\n- [ ] Z2 — тоже вне раздела\n'

  const { steps } = parseRoadmap(md)

  assert.deepEqual(steps.map(s => s.id), ['A1', 'A2'])
  assert.equal(steps[0].estimate, undefined)
  assert.deepEqual(steps[0].dependsOn, [])
})

test('U5: межроадмапные зависимости сохраняют слаг', () => {
  const md = '## Задачи\n\n- [ ] A1 — Один (Jira: TBD) (depends: ui-kit-e2e:B1, ui-kit-e2e:B2, A1)\n'

  assert.deepEqual(parseRoadmap(md).steps[0]?.dependsOn, ['ui-kit-e2e:B1', 'ui-kit-e2e:B2', 'A1'])
})

test('U6: неразборчивый тег даёт ошибку с номером строки', () => {
  const md = '## Задачи\n\n- [ ] A1 — Один (Jira: TBD)\n- [ ] A2 — Два (est: много / agent: мало)\n- [ ] A3 — Три (est: 1–2д / 0.5–1д)\n- [ ] A4 — Четыре (est: 1–2д / agent: 1–2д\n- [ ] A5 — Пять (depends: A1\n'

  const { steps, problems } = parseRoadmap(md)

  assert.deepEqual(problems.map(p => [p.step, p.line]), [['A2', 4], ['A3', 5], ['A4', 6], ['A5', 7]])
  assert.match(problems[0].message, /est/)
  assert.match(problems[3].message, /depends/)
  assert.deepEqual(steps.map(s => s.id), ['A1', 'A2', 'A3', 'A4', 'A5'])
  assert.deepEqual(steps[4].dependsOn, [])
})

test('U7: состояние читается, отсутствующее и повреждённое различаются', () => {
  const root = tempDir()
  const good = write(root, 'ok/roadmap-state.json', stateJson([stepState('A1')]))
  const bad = write(root, 'bad/roadmap-state.json', '{ broken')
  const shapeless = write(root, 'shapeless/roadmap-state.json', JSON.stringify({ feature: 'f', steps: [{ id: 'A1', status: 'closed' }] }))
  const legacy = write(root, 'legacy/roadmap-state.json', JSON.stringify({ feature: 'f', roadmapPath: 'x', updatedAt: 'y', steps: [{ id: 'A1', title: 'A1', ticket: 'TBD', dependsOn: [], stepFolder: null, status: 'closed', specPath: null, testPlanPath: null, planPath: null }] }))

  const ok = readState(good)
  assert.equal(ok.kind, 'ok')
  assert.deepEqual(ok.kind === 'ok' ? ok.state.steps.map(s => s.id) : [], ['A1'])
  assert.deepEqual(readState(`${root}/none/roadmap-state.json`), { kind: 'missing' })
  const broken = readState(bad)
  assert.equal(broken.kind, 'error')
  assert.ok(broken.kind === 'error' && broken.message.length > 0)
  assert.equal(readState(shapeless).kind, 'error')
  assert.equal(readState(legacy).kind, 'ok')
})

test('U8: оба существующих роадмапа разбираются целиком', () => {
  const tool = parseRoadmap(readFileSync(fixture('roadmap-tool/roadmap.md'), 'utf8'))
  const kit = parseRoadmap(readFileSync(fixture('kit-usability/roadmap.md'), 'utf8'))

  assert.deepEqual(tool.problems, [])
  assert.deepEqual(tool.steps.map(s => [s.id, s.dependsOn]), [['A0', []], ['A1', []], ['B1', ['A0', 'A1']]])
  assert.deepEqual(tool.steps.map(s => s.checked), [true, false, false])
  assert.deepEqual(tool.steps[1].estimate, { manual: { min: 9, max: 14 }, agent: { min: 4.5, max: 7 } })
  assert.deepEqual(kit.problems, [])
  assert.deepEqual(kit.steps.map(s => [s.id, s.dependsOn]), [['A1', []], ['A2', ['A1']], ['B1', []], ['B2', []], ['C1', []], ['C2', ['A1', 'C1']], ['D1', ['A1', 'C1']], ['E1', ['C1']], ['E2', ['E1']], ['E3', ['E2']], ['F1', []]])
  assert.deepEqual(kit.steps[0].estimate, { manual: { min: 1, max: 3 }, agent: { min: 0.5, max: 1.5 } })
})

test('U9: обе формы заголовка и шаг без необязательных тегов', () => {
  const tasks = parseRoadmap('## Задачи\n\n- [ ] A1 — Голый шаг\n')
  const list = parseRoadmap('## Список задач\n\n- [ ] B1 — Голый шаг\n')

  for (const parsed of [tasks, list]) {
    assert.equal(parsed.steps.length, 1)
    assert.equal(parsed.steps[0].ticket, undefined)
    assert.equal(parsed.steps[0].estimate, undefined)
    assert.deepEqual(parsed.steps[0].dependsOn, [])
  }
})
