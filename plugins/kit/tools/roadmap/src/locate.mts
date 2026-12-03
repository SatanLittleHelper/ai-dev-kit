import { readFileSync } from 'node:fs'
import { parseRoadmap } from './parse.mts'
import { listRoadmaps } from './roadmaps.mts'
import type { RoadmapRef } from './roadmaps.mts'
import { parseStateText } from './state.mts'
import { blocked, needsInput } from './types.mts'
import type { Blocked, RoadmapState, StateStep } from './types.mts'

interface LocatedStep {
  kind: 'ok'
  ref: RoadmapRef
  state: RoadmapState
  stateText: string
  markdown: string
  step: StateStep
}

export function locateStep(root: string, id: string, slug?: string): LocatedStep | Blocked | ReturnType<typeof needsInput> {
  const matches: LocatedStep[] = []
  for (const ref of listRoadmaps(root, slug)) {
    const markdown = readFileSync(ref.roadmapFile, 'utf8')
    const stateText = (() => {
      try {
        return readFileSync(ref.stateFile, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
    })()
    if (stateText === undefined) {
      if (slug !== undefined || parseRoadmap(markdown).steps.some(step => step.id === id)) {
        return blocked(`У роадмапа ${ref.slug} нет состояния. Выполните roadmap init ${ref.slug}.`)
      }
      continue
    }
    const parsed = parseStateText(stateText)
    if (parsed.kind === 'error') return blocked(`${ref.slug}: ${parsed.message}`)

    const step = parsed.state.steps.find(candidate => candidate.id === id)
    if (step) matches.push({ kind: 'ok', ref, state: parsed.state, stateText, markdown, step })
  }
  if (matches.length > 1) return needsInput('В каком роадмапе шаг?', matches.map(match => match.ref.slug))

  return matches[0] ?? blocked(`Шаг ${id} не найден.`)
}
