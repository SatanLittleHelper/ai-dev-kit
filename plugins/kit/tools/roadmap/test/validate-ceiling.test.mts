import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseRoadmap } from '../src/parse.mts'
import type { RoadmapState, StateStep } from '../src/types.mts'
import { validateRoadmaps } from '../src/validate.mts'
import { read, roadmapMd, stateJson, stepLine, stepState, tempDir, write } from './support.mts'

function repoWith(est: string, manual = { min: 1, max: 3 }, agent = { min: 1, max: 5 }) {
  const root = tempDir()
  write(root, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd(stepLine('A1', { est })))
  write(root, 'docs/feat/roadmap-state.json', stateJson([stepState('A1', { estimate: { manual, agent, basis: 'initial', actualDays: null } })]))
  return root
}
const roadmapPath = (slug: string): string => `docs/${slug}/2026-01-01-${slug}-roadmap.md`
const statePath = (slug: string): string => `docs/${slug}/roadmap-state.json`
const readRoadmap = (root: string, slug: string): string => read(root, roadmapPath(slug))
const stepIds = (root: string, slug: string): string[] => parseRoadmap(readRoadmap(root, slug)).steps.map(step => step.id)

function repoFromFixture(slug: string): string {
  const root = tempDir()
  write(root, roadmapPath(slug), readFileSync(new URL(`./fixtures/${slug}/roadmap.md`, import.meta.url), 'utf8'))
  write(root, statePath(slug), readFileSync(new URL(`./fixtures/${slug}/state.json`, import.meta.url), 'utf8'))
  return root
}

function corruptEstimate(root: string, slug: string, id: string, change: Pick<NonNullable<StateStep['estimate']>, 'agent'>): string {
  const broken = tempDir()
  const markdown = readRoadmap(root, slug)
  const step = parseRoadmap(markdown).steps.find(item => item.id === id)
  assert.ok(step)
  const lines = markdown.split('\n')
  assert.match(lines[step.line - 1], /agent: [^)]+/)
  lines[step.line - 1] = lines[step.line - 1].replace(/agent: [^)]+/, `agent: ${change.agent.min}–${change.agent.max}д`)
  write(broken, roadmapPath(slug), lines.join('\n'))

  const state: RoadmapState = JSON.parse(read(root, statePath(slug)))
  const saved = state.steps.find(item => item.id === id)
  assert.ok(saved?.estimate)
  saved.estimate.agent = change.agent
  write(broken, statePath(slug), JSON.stringify(state))
  return broken
}

const messages = (root: string, slug = 'feat') => validateRoadmaps(root, slug).map(problem => problem.message).join('|')

test('U24: потолок по agent.max; manual проверяется только на min ≤ max', () => {
  assert.equal(messages(repoWith('1–3д / agent: 1–7д', { min: 1, max: 3 }, { min: 1, max: 7 })), '')
  assert.match(messages(repoWith('1–3д / agent: 1–7.5д', { min: 1, max: 3 }, { min: 1, max: 7.5 })), /agent \(7\.5д\) превышает 7 дней/)
  assert.equal(messages(repoWith('1–11д / agent: 1–5д', { min: 1, max: 11 }, { min: 1, max: 5 })), '')
  assert.match(messages(repoWith('5–3д / agent: 1–5д', { min: 5, max: 3 }, { min: 1, max: 5 })), /Минимум диапазона manual больше максимума/)
  const noEstimate = tempDir()
  write(noEstimate, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd(stepLine('A1')))
  write(noEstimate, 'docs/feat/roadmap-state.json', stateJson([stepState('A1', { estimate: null })]))
  assert.equal(messages(noEstimate), '')
})

test('U25: неизвестный слаг даёт blocked-проблему', () => {
  const problems = validateRoadmaps(repoWith('1–3д / agent: 1–5д'), 'нет-такого')
  assert.deepEqual(problems.map(problem => problem.message), ['Роадмап не найден.'])
})

test('U26: фикстуры существующих роадмапов проходят и обрабатываются целиком', () => {
  for (const [slug, steps] of [['roadmap-tool', 3], ['kit-usability', 11]] as const) {
    const root = repoFromFixture(slug) // копия фикстуры из test/fixtures в docs/<slug> временного репозитория
    assert.deepEqual(validateRoadmaps(root, slug), [], slug)
    assert.equal(parseRoadmap(readRoadmap(root, slug)).steps.length, steps)
    // доказательство, что валидатор видит каждый шаг: порча одного шага даёт проблему именно на нём
    for (const id of stepIds(root, slug)) {

      const broken = corruptEstimate(root, slug, id, { agent: { min: 1, max: 99 } })
      assert.ok(validateRoadmaps(broken, slug).some(problem => problem.step === id), `${slug}/${id}`)
    }
  }
})
