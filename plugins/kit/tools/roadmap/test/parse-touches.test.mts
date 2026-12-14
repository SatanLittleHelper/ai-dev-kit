import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseRoadmap } from '../src/parse.mts'
import { validateRoadmaps } from '../src/validate.mts'
import { roadmapMd, stepLine, tempDir, write } from './support.mts'

test('PL-U12: тег touches разбирается и вырезается из заголовка', () => {
  const md = roadmapMd(stepLine('1', { title: 'Телефоны', est: '1–2д / agent: 0.5–1д', touches: ['apps/web-app/a', 'libs/ui-kit/b'] }))

  const { steps, problems } = parseRoadmap(md)

  assert.deepEqual(problems, [])
  assert.deepEqual(steps[0].touches, ['apps/web-app/a', 'libs/ui-kit/b'])
  assert.equal(steps[0].title, 'Телефоны')
})

test('PL-U13: шаг без тега имеет пустой touches и прежний заголовок', () => {
  const { steps } = parseRoadmap(roadmapMd(stepLine('1', { title: 'Телефоны', est: '1–2д / agent: 0.5–1д' })))

  assert.deepEqual(steps[0].touches, [])
  assert.equal(steps[0].title, 'Телефоны')
})

test('PL-U14: validate отклоняет пустой тег touches', () => {
  const root = tempDir()
  write(root, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd('- [ ] 1 — Шаг (Jira: TBD) (touches: )'))

  const problems = validateRoadmaps(root, 'feat')

  assert.ok(problems.some(problem => problem.step === '1' && problem.line === 5 && /touches/.test(problem.message)), JSON.stringify(problems))
})
