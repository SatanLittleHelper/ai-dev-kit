import { updateStepFields } from '../../roadmap/src/json-edit.mts'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { TaskState } from './types.mts'

const ORDER = ['not-started', 'spec-drafted', 'spec-validated', 'plan-drafted', 'implemented', 'closed']
const ROADMAP_CLI = fileURLToPath(new URL('../../roadmap/cli/main.mts', import.meta.url))
const quote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'"

interface RoadmapStep {
  id?: string
  status?: string
  stepFolder?: string | null
  specPath?: string | null
  testPlanPath?: string | null
  planPath?: string | null
}

interface Located {
  folder: string
  file: string
  text: string
  roadmap: { steps?: RoadmapStep[]; updatedAt?: string }
  step: RoadmapStep
}

const warnings: string[] = []

export const takeRoadmapWarnings = (): string[] => warnings.splice(0)

// Проверка закрытия и синхронизация могут обнаружить один и тот же сбой.
const warn = (error: unknown): void => {
  const message = `Состояние роадмапа не прочитано или не обновлено: ${error instanceof Error ? error.message : String(error)}`
  if (!warnings.includes(message)) warnings.push(message)
}

const evidenceOf = (state: TaskState, name: string): string | undefined => {
  const stage = state.stages.find(candidate => candidate.name === name)
  return stage?.status === 'done' && stage.evidence ? stage.evidence : undefined
}

// Статус шага по закрытым стадиям задачи; undefined, если flow пока ничего не подтвердил.
function derivedStatus(state: TaskState): string | undefined {
  if (evidenceOf(state, 'implement') !== undefined) return 'implemented'
  if (evidenceOf(state, 'plan') !== undefined) return 'plan-drafted'
  if (evidenceOf(state, 'spec') !== undefined) return 'spec-validated'
  return undefined
}

function locate(root: string, state: TaskState): Located | undefined {
  if (!state.stepDir) return undefined

  const stepDir = state.stepDir.replace(/\/+$/, '')
  const folder = `${stepDir}/`
  const file = join(root, dirname(dirname(stepDir)), 'roadmap-state.json')
  if (!existsSync(file)) return undefined

  const text = readFileSync(file, 'utf8')
  const roadmap = JSON.parse(text) as Located['roadmap']
  const steps = roadmap.steps ?? []
  const step = steps.find(candidate => candidate.stepFolder === folder) ?? steps.find(candidate => candidate.id === state.id && !candidate.stepFolder)

  return step ? { folder, file, text, roadmap, step } : undefined
}

export type RoadmapStepCheck = { found: false } | { found: true; id: string; folder: string; status?: string }

export function roadmapStep(root: string, state: TaskState): RoadmapStepCheck {
  try {
    const located = locate(root, state)
    if (!located) return { found: false }

    const { step, folder } = located
    return { found: true, id: step.id ?? state.id, folder: step.stepFolder || folder, status: step.status }
  } catch (error) {
    warn(error)
    return { found: false }
  }
}

function sync(root: string, state: TaskState): void {
  const located = locate(root, state)
  if (!located || located.step.status === 'closed') return

  const { folder, file, text, roadmap, step } = located

  step.stepFolder = folder
  const spec = evidenceOf(state, 'spec')
  const testPlan = evidenceOf(state, 'test-plan')
  const plan = evidenceOf(state, 'plan')
  if (spec !== undefined) step.specPath = spec
  if (testPlan !== undefined) step.testPlanPath = testPlan
  if (plan !== undefined) step.planPath = plan

  const status = derivedStatus(state)
  if (status !== undefined && ORDER.indexOf(status) > ORDER.indexOf(step.status ?? 'not-started')) step.status = status

  const original = JSON.parse(text) as typeof roadmap
  if (JSON.stringify({ ...original, updatedAt: undefined }) === JSON.stringify({ ...roadmap, updatedAt: undefined })) return

  const previous = original.steps?.[roadmap.steps?.indexOf(step) ?? -1]
  const changes: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(step)) {
    if (JSON.stringify(value) !== JSON.stringify((previous as Record<string, unknown> | undefined)?.[key])) changes[key] = value
  }
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, updateStepFields(text, roadmap.steps?.indexOf(step) ?? -1, changes))
  renameSync(temporary, file)
}

export function closeCommand(root: string, state: TaskState, step = roadmapStep(root, state)): string | undefined {
  const slug = state.stepDir?.split('/')[1]
  return step.found && slug ? `node ${quote(ROADMAP_CLI)} close ${step.id} --roadmap ${slug}` : undefined
}

// Состояние роадмапа вторично: любой сбой (чужой файл, права, JSON) не должен мешать работе flow.
export function syncRoadmapState(root: string, state: TaskState): void {
  try {
    sync(root, state)
  } catch (error) {
    warn(error)
  }
}
