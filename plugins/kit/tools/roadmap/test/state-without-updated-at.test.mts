import assert from 'node:assert/strict'
import { test } from 'node:test'
import { closeStep } from '../src/close.mts'
import { initRoadmap } from '../src/init.mts'
import { markStep } from '../src/mark.mts'
import { pickStep } from '../src/pick.mts'
import { parseStateText } from '../src/state.mts'
import { setStepTicket } from '../src/ticket.mts'
import { validateRoadmaps } from '../src/validate.mts'
import { GITHUB, closeRepo, commitAll, flowStub, hostRunner, okJson, okTime, pushAll, read, repoWithOrigin, roadmapMd, stateJson, stepLine, stepState, taskWith, tempDir, write } from './support.mts'

const EST = '1–2д / agent: 0.5–1д'
const rawState = (root: string, slug: string): Record<string, unknown> => JSON.parse(read(root, `docs/${slug}/roadmap-state.json`))
type Raw = { id: string; status: string; ticket: string; stepFolder: string | null; estimate: { manual: { min: number } } }[]

test('PL-U56: init не пишет updatedAt, состояние проходит validate', () => {
  const root = tempDir()
  write(root, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd(stepLine('A1', { est: EST })))

  assert.equal(initRoadmap(root, 'feat').result, 'ok')

  const state = rawState(root, 'feat')
  assert.equal('updatedAt' in state, false)
  assert.deepEqual((state.steps as Raw).map(step => [step.id, step.status]), [['A1', 'not-started']])
  assert.deepEqual(validateRoadmaps(root, 'feat'), [])
})

test('PL-U56: pick записывает папку шага и не пишет updatedAt', () => {
  const { work } = repoWithOrigin()
  write(work, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd(stepLine('A1', { est: EST })))
  write(work, 'docs/feat/roadmap-state.json', stateJson([stepState('A1')]))
  commitAll(work, 'init')
  pushAll(work)

  const res = pickStep(work, 'A1', { branch: 'b1', stepSlug: 'core', run: hostRunner({ gh: () => okJson([]) }, GITHUB).run, env: {} })

  assert.equal(res.result, 'ok')
  const state = rawState(work, 'feat')
  assert.equal('updatedAt' in state, false)
  assert.equal((state.steps as Raw)[0].stepFolder, 'docs/feat/steps/core/')
})

test('PL-U56: mark записывает оценку и не пишет updatedAt', () => {
  const { root } = closeRepo()

  const res = markStep(root, 'B1', { roadmap: 'rm', manual: { min: 2, max: 3 }, agent: { min: 1, max: 2 }, basis: 'spec-validated' })

  assert.equal(res.result, 'ok')
  const state = rawState(root, 'rm')
  assert.equal('updatedAt' in state, false)
  assert.equal((state.steps as Raw)[0].estimate.manual.min, 2)
})

test('PL-U56: ticket записывает ключ и не пишет updatedAt', () => {
  const { root } = closeRepo()

  assert.equal(setStepTicket(root, 'B2', { roadmap: 'rm', key: 'KEY-9' }).result, 'ok')

  const state = rawState(root, 'rm')
  assert.equal('updatedAt' in state, false)
  assert.equal((state.steps as Raw).find(step => step.id === 'B2')?.ticket, 'KEY-9')
})

test('PL-U56: close закрывает шаг и не пишет updatedAt', () => {
  const { root, hashes } = closeRepo()

  const res = closeStep(root, 'B1', { roadmap: 'rm', run: flowStub({ default: okTime(1.2, taskWith(hashes)) }) })

  assert.equal(res.result, 'ok')
  const state = rawState(root, 'rm')
  assert.equal('updatedAt' in state, false)
  assert.equal((state.steps as Raw)[0].status, 'closed')
})

test('PL-U57: состояние со старым updatedAt читается, поле отбрасывается', () => {
  const root = tempDir()
  write(root, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd(stepLine('A1', { est: EST })))
  write(root, 'docs/feat/roadmap-state.json', stateJson([stepState('A1')]))

  const parsed = parseStateText(read(root, 'docs/feat/roadmap-state.json'))

  assert.equal(parsed.kind, 'ok')
  assert.equal(parsed.kind === 'ok' && 'updatedAt' in parsed.state, false)
  assert.deepEqual(validateRoadmaps(root, 'feat'), [])
})
