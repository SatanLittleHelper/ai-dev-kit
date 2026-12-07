import { resolveForeign } from './deps.mts'
import { behind, defaultBranch, fetchOrigin, revision, SnapshotError } from './git.mts'
import { syncPulls } from './overlay.mts'
import type { PrSync, PullSnapshot } from './overlay.mts'
import { gitRef } from './source.mts'
import type { Source } from './source.mts'
import { parseStateText } from './state.mts'
import { blocked, errorMessage, ok } from './types.mts'
import type { Blocked, Runner, StateStep } from './types.mts'

export interface StepStatus {
  id: string
  title: string
  status: 'closed' | 'ready' | 'blocked' | 'in-flight' | 'stackable'
  waitingFor?: string[]
  waitingPrs?: number[]
  baseSha?: string
  pr?: { number: number; status: string; specPath: string | null }
  base?: { branch: string; pr: number }
}

interface StatusDetails {
  result: 'ok'
  default: string
  behind: number
  prSync: PrSync
  roadmaps: { slug: string; steps: StepStatus[] }[]
  warnings?: string[]
}
export type StatusResponse = StatusDetails | Blocked

function mainStates(source: Source, warn: (message: string) => void): Map<string, Map<string, StateStep>> {
  const states = new Map<string, Map<string, StateStep>>()
  for (const slug of source.listRoadmapDirs()) {
    const file = source.read(`docs/${slug}/roadmap-state.json`)
    if (file.kind === 'missing') continue
    if (file.kind === 'error') throw new SnapshotError(`Роадмап «${slug}»: ${file.message}`)
    const parsed = parseStateText(file.text)
    if (parsed.kind === 'error') {
      warn(`Роадмап «${slug}»: ${parsed.message}`)
      continue
    }
    states.set(slug, new Map(parsed.state.steps.map(step => [step.id, step])))
  }
  return states
}

function inFlight(step: StateStep, pull: PullSnapshot): StepStatus {
  return {
    id: step.id, title: step.title, status: 'in-flight',
    pr: { number: pull.number, status: step.status, specPath: step.specPath },
  }
}

function dependencyAt(slug: string, dep: string): { slug: string; id: string } {
  const [first, id] = dep.split(':')
  return id === undefined ? { slug, id: first } : { slug: first, id }
}

function stackBase(pulls: PullSnapshot[], dependencies: { slug: string; id: string }[]): PullSnapshot | undefined {
  const candidates = pulls.filter(pull => dependencies.every(dep =>
    pull.state(dep.slug).some(step => step.id === dep.id && step.status === 'closed')))
  const parentBranches = new Set(candidates.map(pull => pull.base))
  return candidates.find(pull => !parentBranches.has(pull.head)) ?? candidates[0]
}

function classify(
  step: StateStep, slug: string, steps: Map<string, StateStep>, source: Source,
  pulls: PullSnapshot[], sha: string, warn: (message: string) => void,
): StepStatus {
  const { id, title } = step
  if (step.status === 'closed') return { id, title, status: 'closed' }
  for (const pull of pulls) {
    const changed = pull.changed.get(slug)?.get(id)
    if (changed) return { ...inFlight(changed, pull), title }
  }
  const waitingFor = step.dependsOn.filter(dep => {
    if (!dep.includes(':')) return steps.get(dep)?.status !== 'closed'
    const target = dependencyAt(slug, dep)
    const resolved = resolveForeign(source, target.slug, target.id)
    if (resolved === 'unreadable') warn(`Не удалось прочитать состояние для зависимости ${dep}.`)
    return resolved !== 'closed'
  })
  const external = step.blockedBy ?? []
  if (!waitingFor.length) {
    return external.length ? { id, title, status: 'blocked', waitingFor: external } : { id, title, status: 'ready', baseSha: sha }
  }

  const dependencies = waitingFor.map(dep => dependencyAt(slug, dep))
  const candidate = stackBase(pulls, dependencies)
  // Снятие ожидания записывается явным []. Ветка без поля может предшествовать блокировке.
  const externalStack = candidate?.state(slug).find(item => item.id === id)?.blockedBy ?? external
  if (candidate && !externalStack.length) {
    return { id, title, status: 'stackable', waitingFor, baseSha: candidate.sha, base: { branch: candidate.head, pr: candidate.number } }
  }
  const waitingPrs = pulls.filter(pull => dependencies.some(dep => pull.changed.get(dep.slug)?.has(dep.id))).map(pull => pull.number)
  return { id, title, status: 'blocked', waitingFor: [...waitingFor, ...externalStack], waitingPrs }
}

export function statusOf(root: string, options: { slug?: string; run: Runner; env?: NodeJS.ProcessEnv }): StatusResponse {
  const { run, env = process.env } = options
  try {
    fetchOrigin(run, root)
    const branch = defaultBranch(run, root)
    const sha = revision(run, root, `refs/remotes/origin/${branch}`)
    const distance = behind(run, root, sha)
    const warnings = new Set<string>()
    const warn = (message: string) => { warnings.add(message) }
    const source = gitRef(run, root, sha)
    const main = mainStates(source, warn)
    const { prSync, pulls } = syncPulls(root, run, env, main, warn)

    const result = new Map<string, Map<string, StepStatus>>()
    for (const [slug, steps] of main) {
      if (options.slug !== undefined && options.slug !== slug) continue
      result.set(slug, new Map([...steps].map(([id, step]) => [id, classify(step, slug, steps, source, pulls, sha, warn)])))
    }
    for (const pull of pulls) {
      for (const [slug, changes] of pull.changed) {
        if (options.slug !== undefined && options.slug !== slug) continue
        const steps = result.get(slug) ?? new Map<string, StepStatus>()
        for (const [id, step] of changes) {
          if (!steps.has(id)) steps.set(id, inFlight(step, pull))
        }
        if (steps.size) result.set(slug, steps)
      }
    }

    return ok({
      default: branch, behind: distance, prSync,
      roadmaps: [...result].map(([slug, steps]) => ({ slug, steps: [...steps.values()] })),
      ...(warnings.size && { warnings: [...warnings] }),
    })
  } catch (error) {
    return blocked(errorMessage(error))
  }
}
