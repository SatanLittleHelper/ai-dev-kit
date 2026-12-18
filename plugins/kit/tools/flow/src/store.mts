import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { syncRoadmapState } from './roadmap-sync.mts'
import { DECISIONS } from './decision.mts'
import { IMPLEMENT_METHODS, stageNamesFor } from './stages.mts'
import type { StageName } from './stages.mts'
import type { TaskState } from './types.mts'

export class CorruptedState extends Error {
  path: string

  constructor(path: string, detail?: string) {
    super(`Состояние повреждено: ${path}${detail ? ` (${detail})` : ''}`)
    this.name = 'CorruptedState'
    this.path = path
  }
}

const STATUSES = ['pending', 'done', 'skipped']

function stagesProblem(stages: unknown[], names: readonly StageName[]): string | null {
  if (stages.length !== names.length) return `ожидалось ${names.length} стадий, найдено ${stages.length}`

  for (const [index, name] of names.entries()) {
    const stage = stages[index] as { name?: unknown; status?: unknown } | null
    if (!stage || stage.name !== name) return `на позиции ${index + 1} ожидалась стадия ${name}`
    if (typeof stage.status !== 'string' || !STATUSES.includes(stage.status)) return `недопустимый статус стадии ${name}`
  }

  return null
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export const isValidId = (id: string): boolean => ID_PATTERN.test(id)

export const stateDir = (root: string): string => join(root, 'tmp', 'flow')

export const statePath = (root: string, id: string): string => join(stateDir(root), `${id}.json`)

function parse(path: string): TaskState {
  let json: unknown
  try {
    json = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new CorruptedState(path)
  }

  const candidate = json as Partial<TaskState> | null
  if (!candidate || typeof candidate.id !== 'string' || !isValidId(candidate.id) || candidate.id !== basename(path, '.json') || !Array.isArray(candidate.stages)) throw new CorruptedState(path)
  if (candidate.tracker !== undefined && candidate.tracker !== 'jira') throw new CorruptedState(path, 'недопустимый трекер задачи')
  if (candidate.jiraInstance !== undefined && (typeof candidate.jiraInstance !== 'string' || candidate.tracker !== 'jira')) {
    throw new CorruptedState(path, 'недопустимый экземпляр Jira')
  }

  if (candidate.method !== undefined && !(IMPLEMENT_METHODS as readonly unknown[]).includes(candidate.method)) throw new CorruptedState(path, 'недопустимый метод реализации')

  if (candidate.type !== undefined && candidate.type !== 'bug' && candidate.type !== 'task' && candidate.type !== 'quick') throw new CorruptedState(path, 'недопустимый тип задачи')
  if (candidate.decision !== undefined && !(DECISIONS as readonly unknown[]).includes(candidate.decision)) throw new CorruptedState(path, 'недопустимое решение диагноза')

  if (candidate.route !== undefined && candidate.route !== 'parallel') throw new CorruptedState(path, 'недопустимый маршрут')

  const problem = stagesProblem(candidate.stages, stageNamesFor(candidate.type, candidate.route))
  if (problem) throw new CorruptedState(path, problem)

  return candidate as TaskState
}

export function readState(root: string, id: string): TaskState | null {
  if (!isValidId(id)) return null

  const path = statePath(root, id)
  return existsSync(path) ? parse(path) : null
}

export function writeState(root: string, state: TaskState): void {
  mkdirSync(stateDir(root), { recursive: true })
  const path = statePath(root, state.id)
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx' })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
  syncRoadmapState(root, state)
}

const stateFiles = (root: string): string[] => {
  const dir = stateDir(root)
  return existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.json')).sort().map(name => join(dir, name)) : []
}

export const listStates = (root: string): TaskState[] => stateFiles(root).map(parse)

// Только исправные состояния по возрастанию id: повреждённый файл пропускается, а не роняет весь список.
export function readableStates(root: string): TaskState[] {
  return stateFiles(root)
    .flatMap(path => {
      try {
        return [parse(path)]
      } catch {
        return []
      }
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

// Задачи, чей stepDir равен папке (хвостовые слэши не учитываются).
export function listByStepDir(root: string, stepDir: string): TaskState[] {
  const dir = stepDir.replace(/\/+$/, '')
  return listStates(root).filter(state => typeof state.stepDir === 'string' && state.stepDir.replace(/\/+$/, '') === dir)
}
