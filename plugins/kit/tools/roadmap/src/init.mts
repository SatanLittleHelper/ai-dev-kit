import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { relative } from 'node:path'
import { estimateRangeProblems, renderEstimate } from './estimate.mts'
import { parseRoadmap } from './parse.mts'
import { listRoadmaps } from './roadmaps.mts'
import { serializeState, writeFileAtomic } from './state.mts'
import { blocked, errorMessage, ok } from './types.mts'
import type { CommandResponse, Io, RoadmapState } from './types.mts'

type InitResponse = CommandResponse<{ slug: string }>

export function initRoadmap(root: string, slug: string, options: { io?: Io; now?: () => Date } = {}): InitResponse {
  try {
    const roadmap = listRoadmaps(root, slug)[0]
    if (!roadmap) return blocked(`Роадмап «${slug}» не найден.`)
    if (existsSync(roadmap.stateFile)) return blocked(`Состояние роадмапа «${slug}» уже существует.`)

    const markdown = readFileSync(roadmap.roadmapFile, 'utf8')
    const { steps, problems } = parseRoadmap(markdown)
    if (problems.length) return blocked(undefined, problems.map(problem => ({ ...problem, slug })))

    const state: RoadmapState = {
      feature: slug,
      roadmapPath: relative(root, roadmap.roadmapFile),
      updatedAt: (options.now?.() ?? new Date()).toISOString(),
      steps: steps.map(step => ({
        id: step.id,
        title: step.title,
        ticket: step.ticket ?? 'TBD',
        dependsOn: step.dependsOn,
        estimate: step.estimate ? { ...step.estimate, basis: 'initial', actualDays: null } : null,
        stepFolder: null,
        status: step.checked ? 'closed' : 'not-started',
        specPath: null,
        testPlanPath: null,
        planPath: null,
      })),
    }
    const invalid = estimateRangeProblems(state.steps, steps, slug)
    if (invalid.length) return blocked(undefined, invalid)
    const rendered = renderEstimate(markdown, state.steps)
    const stateText = serializeState(state)
    writeFileAtomic(roadmap.stateFile, stateText, options.io)
    try {
      if (rendered.text !== markdown) writeFileAtomic(roadmap.roadmapFile, rendered.text, options.io)
    } catch (error) {
      try {
        unlinkSync(roadmap.stateFile)
      } catch (rollbackError) {
        throw new Error(`${errorMessage(error)}. Не удалось откатить создание состояния: ${errorMessage(rollbackError)}`)
      }
      throw error
    }
    return ok({ slug })
  } catch (error) {
    return blocked(errorMessage(error))
  }
}
