import assert from 'node:assert/strict'
import { test } from 'node:test'
import { closeStep } from '../src/close.mts'
import { markStep } from '../src/mark.mts'
import { pickStep } from '../src/pick.mts'
import type { Runner, StateStep } from '../src/types.mts'
import { GITHUB, commitAll, git, hostRunner, okJson, pushAll, read, repoWithOrigin, roadmapMd, stateJson, stepLine, stepState, write } from './support.mts'

const STATE = 'docs/rm/roadmap-state.json'
const MD = 'docs/rm/2026-12-01-rm-roadmap.md'
const EST = '1–2д / agent: 0.5–1д'

function setImplemented(work: string, id: string): void {
  const state = JSON.parse(read(work, STATE)) as { steps: StateStep[] }
  state.steps.find(step => step.id === id)!.status = 'implemented'
  write(work, STATE, `${JSON.stringify(state, null, 2)}\n`)
}

function finishStep(work: string, id: string, run: Runner): void {
  assert.equal(pickStep(work, id, { roadmap: 'rm', branch: `KEY-${id}`, stepSlug: `s${id}`, run, env: {} }).result, 'ok')
  write(work, `docs/rm/steps/s${id}/design.md`, `Дизайн ${id}\n`)
  setImplemented(work, id)
  assert.equal(markStep(work, id, { roadmap: 'rm', manual: { min: 2, max: 3 }, agent: { min: 1, max: 2 }, basis: 'spec-validated' }).result, 'ok')
  assert.equal(closeStep(work, id, { roadmap: 'rm', noFlow: true, days: 1, run }).result, 'ok')
  commitAll(work, `step ${id}`)
  git(work, 'switch', '-q', 'trunk')
}

test('PL-I1: две ветки с pick, mark и close разных шагов сливаются без конфликтов', () => {
  const { work } = repoWithOrigin()
  const ids = ['1', '2', '3']
  write(work, MD, roadmapMd(...ids.flatMap(id => [stepLine(id, { jira: `KEY-${id}`, est: EST }), `  - Описание шага ${id}`])))
  write(work, STATE, stateJson(ids.map(id => stepState(id, { ticket: `KEY-${id}` })), 'rm').replace('docs/rm/2026-01-01-rm-roadmap.md', MD))
  commitAll(work, 'init')
  pushAll(work)
  const run = hostRunner({ gh: () => okJson([]) }, GITHUB).run

  finishStep(work, '1', run)
  finishStep(work, '2', run)
  git(work, 'switch', '-q', 'KEY-1')
  git(work, 'merge', '-q', '--no-edit', 'KEY-2')

  const state = JSON.parse(read(work, STATE)) as { steps: StateStep[] }
  assert.deepEqual(state.steps.map(step => step.status), ['closed', 'closed', 'not-started'])
  assert.deepEqual(state.steps.map(step => step.estimate?.manual.min), [2, 2, 1])
  assert.match(read(work, MD), /- \[x\] 1 —[\s\S]*- \[x\] 2 —[\s\S]*- \[ \] 3 —/)
})
