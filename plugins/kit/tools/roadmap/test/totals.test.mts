import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { run as runCli } from '../cli/run.mts'
import { closeStep } from '../src/close.mts'
import { estimateRoadmaps } from '../src/estimate.mts'
import { validateRoadmaps } from '../src/validate.mts'
import type { Runner } from '../src/types.mts'
import { TOTALS_STATE_STEPS, TOTALS_STEP_LINES, closeRepo, commitAll, flowStub, hostRunner, okTime, pushAll, read, repoWithOrigin, roadmapMd, stateJson, stateOf, stepLine, stepState, taskWith, tempRepo, write } from './support.mts'

const MD = 'docs/feat/2026-01-01-feat-roadmap.md'
const EST = '1–2д / agent: 0.5–1д'
const OLD_TABLE = '\n## Оценка\n\n| Показатель | Вручную | С агентом |\n|---|---|---|\n| Сумма по шагам | 9–9д | 9–9д |\n| Критический путь | 9–9д | 9–9д |\n| Осталось | 9–9д | 9–9д |\n'

function cli(root: string, argv: string[], runner?: Runner): string {
  let out = ''
  runCli(argv, { cwd: root, out: text => { out += text }, ...(runner ? { runner } : {}) })
  return out
}

function totalsRepo(extra = ''): string {
  const root = tempRepo()
  write(root, MD, roadmapMd(...TOTALS_STEP_LINES) + extra)
  write(root, 'docs/feat/roadmap-state.json', stateJson(TOTALS_STATE_STEPS))
  commitAll(root, 'init')
  return root
}

test('PL-U58: estimate не добавляет таблицу «Оценка» в роадмап без неё', () => {
  const root = totalsRepo()
  const before = read(root, MD)

  assert.equal(estimateRoadmaps(root, { slug: 'feat' }).result, 'ok')

  assert.equal(read(root, MD), before)
})

test('PL-U59: estimate не пересчитывает старую таблицу и печатает свежие итоги', () => {
  const root = totalsRepo(OLD_TABLE)
  const before = read(root, MD)

  const text = cli(root, ['estimate', 'feat', '--text'])

  assert.equal(read(root, MD), before)
  assert.match(text, /Сумма: вручную 8–13д, с агентом 4\.5–8д/)
})

test('PL-U60: estimate выводит точные «Сумму», «Осталось» и «Критический путь»', () => {
  const root = totalsRepo()

  const text = cli(root, ['estimate', 'feat', '--text'])

  assert.match(text, /Сумма: вручную 8–13д, с агентом 4\.5–8д/)
  assert.match(text, /Осталось: вручную 7–11д, с агентом 4–7д/)
  assert.match(text, /Критический путь: вручную 4–6д, с агентом 2\.5–4д \(4 → 5\)/)
})

test('PL-U62: роадмап без таблицы «Оценка» проходит validate, со старой таблицей тоже', () => {
  for (const extra of ['', OLD_TABLE]) {
    const root = totalsRepo(extra)

    assert.deepEqual(validateRoadmaps(root, 'feat'), [], extra ? 'со старой таблицей' : 'без таблицы')
  }
})

test('PL-U63: close меняет только запись своего шага и его чекбокс', () => {
  const { root, hashes } = closeRepo()
  const mdPath = 'docs/rm/2026-12-01-rm-roadmap.md'
  write(root, mdPath, read(root, mdPath).replace('B2 — B2 (Jira: TBD) (est: 1–2д / agent: 1–2д)', 'B2 — B2 (Jira: TBD) (est: 5–6д / agent: 1–2д)').replace('B1 — B1 (Jira: KEY-7) (est: 1–2д / agent: 1–2д)', 'B1 — B1 (Jira: KEY-7) (est: 3–4д / agent: 1–2д)'))
  const mdBefore = read(root, mdPath).split('\n')
  const stateBefore = stateOf(root)

  const res = closeStep(root, 'B1', { roadmap: 'rm', run: flowStub({ default: okTime(1.2, taskWith(hashes)) }) })

  assert.equal(res.result, 'ok')
  assert.equal(read(root, mdPath), mdBefore.join('\n').replace('- [ ] B1', '- [x] B1'))
  const stateAfter = stateOf(root)
  assert.equal(stateAfter.updatedAt, stateBefore.updatedAt)
  assert.deepEqual(stateAfter.steps[1], stateBefore.steps[1])
  assert.deepEqual(Object.keys(stateAfter.steps[0]), Object.keys(stateBefore.steps[0]))
  assert.deepEqual([stateAfter.steps[0].status, stateAfter.steps[0].planPath, stateAfter.steps[0].testPlanPath, stateAfter.steps[0].estimate?.actualDays], ['closed', null, null, 1.2])
})

test('PL-U67: close последнего шага в чистой папке удаляет роадмап', () => {
  const { work: root } = repoWithOrigin()
  const md = 'docs/rm/2026-12-01-rm-roadmap.md'
  write(root, md, roadmapMd(stepLine('1', { checked: true, est: EST }), stepLine('2', { est: EST })))
  write(root, 'docs/rm/roadmap-state.json', stateJson([stepState('1', { status: 'closed' }), stepState('2', { status: 'implemented', stepFolder: 'docs/rm/steps/s2/' })], 'rm').replace('docs/rm/2026-01-01-rm-roadmap.md', md))
  commitAll(root, 'init')
  pushAll(root)

  const res = closeStep(root, '2', { roadmap: 'rm', noFlow: true, days: 1, run: hostRunner().run })

  assert.equal(res.result, 'ok')
  assert.equal(existsSync(join(root, 'docs/rm')), false)
})
