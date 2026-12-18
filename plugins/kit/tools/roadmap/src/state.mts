import { updateStepFields } from './json-edit.mts'
import { closeSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { errorMessage, STATUSES } from './types.mts'
import type { Io, RoadmapState, StateStep } from './types.mts'

export type StateRead = { kind: 'missing' } | { kind: 'ok'; state: RoadmapState } | { kind: 'error'; message: string }
type ParsedState = Exclude<StateRead, { kind: 'missing' }>

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isRange = (value: unknown): boolean =>
  isObject(value) && Number.isFinite(value.min) && Number.isFinite(value.max)

const PATH_KEYS = ['stepFolder', 'specPath', 'testPlanPath', 'planPath'] as const

function stepProblems(value: unknown, position: number): string[] {
  if (!isObject(value)) return [`шаг ${position}: ожидается объект`]
  const label = typeof value.id === 'string' && value.id ? `шаг ${value.id}` : `шаг ${position}`
  const problems: string[] = []
  if (typeof value.id !== 'string') problems.push(`${label}: id должен быть строкой`)
  if (typeof value.title !== 'string') problems.push(`${label}: title должен быть строкой`)
  if (typeof value.ticket !== 'string') problems.push(`${label}: ticket должен быть строкой`)
  if (!STATUSES.some(item => item === value.status)) problems.push(`${label}: status ${JSON.stringify(value.status)} недопустим, допустимы: ${STATUSES.join(', ')}`)
  if (!Array.isArray(value.dependsOn) || !value.dependsOn.every(item => typeof item === 'string')) problems.push(`${label}: dependsOn должен быть массивом строк`)
  for (const key of PATH_KEYS) if (value[key] != null && typeof value[key] !== 'string') problems.push(`${label}: ${key} должен быть null или строкой`)
  if (!(value.estimate == null || (isObject(value.estimate) && isRange(value.estimate.manual) && isRange(value.estimate.agent)))) problems.push(`${label}: estimate должен быть null или объектом с диапазонами manual и agent`)
  if (value.blockedBy != null
    && !(Array.isArray(value.blockedBy) && value.blockedBy.every(item => typeof item === 'string' && item.trim()))) {
    problems.push(`${label}: blockedBy должен быть null или массивом непустых строк`)
  }
  return problems
}

function stateProblems(value: unknown): string[] {
  if (!isObject(value)) return ['корень файла должен быть объектом']
  const problems: string[] = []
  for (const key of ['feature', 'roadmapPath'] as const) if (typeof value[key] !== 'string') problems.push(`${key} должен быть строкой`)
  if (value.updatedAt != null && typeof value.updatedAt !== 'string') problems.push('updatedAt должен быть строкой')
  if (!Array.isArray(value.steps)) return [...problems, 'steps должен быть массивом']
  return [...problems, ...value.steps.flatMap((step, index) => stepProblems(step, index + 1))]
}

// Нормализация держит in-memory шаг в типе StateStep (пути null, а не undefined)
// и приводит оба снимка overlay.differs (строгий !== по путям) к одной форме — иначе «нет ключа» vs null дают ложный in-flight.
function normalizeStep(value: StateStep): StateStep {
  const step = { ...value }
  for (const key of PATH_KEYS) step[key] ??= null
  if (step.blockedBy === null) delete step.blockedBy // явный null равноправен отсутствию: ключ убирается, тип остается string[]
  return step
}

export function parseStateText(text: string): ParsedState {
  try {
    const value: unknown = JSON.parse(text)
    const problems = stateProblems(value)
    if (problems.length) {
      const shown = problems.slice(0, 5).join('; ')
      return { kind: 'error', message: `Неверная структура roadmap-state.json: ${shown}${problems.length > 5 ? ` (и ещё ${problems.length - 5})` : ''}.` }
    }
    const state = value as RoadmapState
    delete state.updatedAt
    return { kind: 'ok', state: { ...state, steps: state.steps.map(normalizeStep) } }
  } catch (error) {
    return { kind: 'error', message: `Не удалось разобрать roadmap-state.json: ${errorMessage(error)}` }
  }
}

export const serializeState = (state: RoadmapState): string => `${JSON.stringify(state, null, 2)}\n`

// Сравниваем нормализованные снимки, чтобы не записывать отсутствующие необязательные поля.
export function updateStateText(text: string, state: RoadmapState): string {
  const baseline = parseStateText(text)
  if (baseline.kind !== 'ok') throw new Error('Не удалось разобрать исходное состояние.')
  for (const [index, step] of state.steps.entries()) {
    const before = baseline.state.steps[index]
    if (!before || before.id !== step.id) throw new Error('Список шагов изменился.')
    const changes: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(step)) {
      if (JSON.stringify(value) !== JSON.stringify((before as unknown as Record<string, unknown>)[key])) changes[key] = value
    }
    if (Object.keys(changes).length) text = updateStepFields(text, index, changes)
  }
  return text
}

export function readState(file: string): StateRead {
  try {
    return parseStateText(readFileSync(file, 'utf8'))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' }
      : { kind: 'error', message: `Не удалось прочитать состояние: ${errorMessage(error)}` }
  }
}

export function writeFileAtomic(file: string, text: string, io?: Io): void {
  const temp = `${file}.${process.pid}.tmp`
  const fd = openSync(temp, 'wx')
  try {
    try {
      writeFileSync(fd, text)
    } finally {
      closeSync(fd)
    }
    const rename = io?.rename ?? renameSync
    rename(temp, file)
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error(`${errorMessage(error)}. Не удалось удалить временный файл: ${errorMessage(cleanupError)}`)
      }
    }
    throw error
  }
}

export function writeIfUnchanged(file: string, expected: string, next: string, io?: Io): void {
  const current = (() => {
    try {
      return readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  })()
  if (current !== expected) throw new Error(`Файл ${file} изменён другим процессом, повторите команду.`)
  writeFileAtomic(file, next, io)
}
