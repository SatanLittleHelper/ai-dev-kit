import { parseRoadmap } from './parse.mts'
import type { Source } from './source.mts'
import { parseStateText } from './state.mts'

export type DepState = 'closed' | 'open' | 'broken' | 'unreadable'

export function resolveForeign(source: Source, slug: string, id: string): DepState {
  if (!source.listRoadmapDirs().includes(slug)) return 'closed'
  const state = source.read(`docs/${slug}/roadmap-state.json`)
  if (state.kind === 'error') return 'unreadable'
  if (state.kind === 'ok') {
    const parsed = parseStateText(state.text)
    if (parsed.kind === 'error') return 'unreadable'
    const step = parsed.state.steps.find(item => item.id === id)
    return step ? (step.status === 'closed' ? 'closed' : 'open') : 'broken'
  }
  const markdown = source.roadmapText(slug)
  if (markdown === undefined) return 'broken'
  const step = parseRoadmap(markdown).steps.find(item => item.id === id)
  return step ? (step.checked ? 'closed' : 'open') : 'broken'
}
