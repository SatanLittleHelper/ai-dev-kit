import { closeSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { errorMessage, STATUSES } from './types.mts'
import type { Io, RoadmapState, StateStep } from './types.mts'

export type StateRead = { kind: 'missing' } | { kind: 'ok'; state: RoadmapState } | { kind: 'error'; message: string }
type ParsedState = Exclude<StateRead, { kind: 'missing' }>

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isRange = (value: unknown): boolean =>
  isObject(value) && Number.isFinite(value.min) && Number.isFinite(value.max)

function isStep(value: unknown): value is StateStep {
  if (!isObject(value)) return false
  const { id, title, ticket, status, dependsOn, estimate } = value
  return typeof id === 'string' && typeof title === 'string' && typeof ticket === 'string'
    && STATUSES.some(item => item === status)
    && Array.isArray(dependsOn) && dependsOn.every(item => typeof item === 'string')
    && ['stepFolder', 'specPath', 'testPlanPath', 'planPath'].every(key => value[key] === null || typeof value[key] === 'string')
    && (estimate == null || (isObject(estimate) && isRange(estimate.manual) && isRange(estimate.agent)))
}

export function parseStateText(text: string): ParsedState {
  try {
    const value: unknown = JSON.parse(text)
    if (!isObject(value) || typeof value.feature !== 'string' || typeof value.roadmapPath !== 'string'
      || typeof value.updatedAt !== 'string' || !Array.isArray(value.steps) || !value.steps.every(isStep)) {
      return { kind: 'error', message: 'Неверная структура roadmap-state.json.' }
    }
    return { kind: 'ok', state: { ...value, feature: value.feature, roadmapPath: value.roadmapPath, updatedAt: value.updatedAt, steps: value.steps } }
  } catch (error) {
    return { kind: 'error', message: `Не удалось разобрать roadmap-state.json: ${errorMessage(error)}` }
  }
}

export const serializeState = (state: RoadmapState): string => `${JSON.stringify(state, null, 2)}\n`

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
