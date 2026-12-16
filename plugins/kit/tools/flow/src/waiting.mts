import { spawnSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { readJsonOrNull, stateDirFor } from '../../sidecar/src/common.mts'
import { activeReview } from '../../sidecar/src/review/background.mts'
import { currentStage } from './responses.mts'
import { isDocumentStage } from './stages.mts'
import type { TaskState } from './types.mts'

// Проверка процесса вынесена в объект, чтобы тесты подставляли своё: жив ли pid и когда он запущен.
export interface Probe {
  alive(pid: number): boolean
  started(pid: number): string | null
}

export const systemProbe: Probe = {
  alive(pid) {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM'
    }
  },
  started(pid) {
    // Локаль и часовой пояс фиксированы: время запуска сверяют разные процессы (хук и flow wait), их окружения могут различаться.
    const run = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } })
    return run.status === 0 && run.stdout.trim() ? run.stdout.trim() : null
  },
}

export interface Marker { pid: number; started: string; target: string; at: string; transition?: { from: string; draft: string; stage: string } }
export interface Awaiting { job: string; period: number }

const folder = (root: string, id: string): string => join(root, 'tmp', 'flow', id)
export const markerPath = (root: string, id: string): string => join(folder(root, id), 'wait.json')
export const awaitingPath = (root: string, id: string): string => join(folder(root, id), 'awaiting-user.json')

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(value))
  renameSync(temporary, path)
}

// Что сейчас ждёт агент: открытый показ или фоновое ревью документа; иначе null.
export function waitTarget(state: TaskState): string | null {
  const stage = currentStage(state)
  if (!stage) return null
  if (state.session?.status === 'open' && state.session.stage === stage) return `show:${state.session.resultFile}`

  const review = isDocumentStage(stage) ? state.reviews?.[stage] : undefined
  return review?.status === 'waiting' ? `review:${review.jobId}` : null
}

export function readMarker(root: string, id: string): Marker | null {
  const value = readJsonOrNull(markerPath(root, id)) as Partial<Marker> | null
  const valid = value && Number.isInteger(value.pid) && typeof value.started === 'string' && typeof value.target === 'string' && typeof value.at === 'string'
  return valid ? value as Marker : null
}

// Пустое время запуска или невозможность его сверить означают устаревший маркер: напоминание безопаснее тихого разрешения.
export const isLive = (marker: Marker, probe: Probe): boolean =>
  marker.started !== '' && probe.alive(marker.pid) && probe.started(marker.pid) === marker.started

export interface Lease {
  // Перед submitDraft, который меняет состояние: guard видит живое ожидание, пока цель в маркере ещё прежняя.
  beginTransition(transition: { draft: string; stage: string }): void
  retarget(target: string): void
  release(): void
}

export type Claim = { ok: true; lease: Lease } | { ok: false; pid: number }

const CONFIRM_MS = 100

export const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// Публикует маркер: готовый временный файл связывается с именем маркера, поэтому файл появляется сразу с полным содержимым.
// Если маркер уже есть, link отказывает (EEXIST), и возвращается false.
function publishNew(path: string, marker: Marker): boolean {
  const temporary = `${path}.${marker.pid}.${process.pid}.new`
  writeFileSync(temporary, JSON.stringify(marker))
  try {
    linkSync(temporary, path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  } finally {
    rmSync(temporary, { force: true })
  }
}

// Одно ожидание на цель. Отказ получает вызов, если жив маркер другого процесса для той же цели или с открытым переходом.
// Устаревший, повреждённый и относящийся к другой цели маркер заменяется; владение подтверждается повторным чтением,
// поэтому из двух одновременных замен остаётся один владелец, а проигравший получает отказ.
export function claim(root: string, id: string, target: string, probe: Probe = systemProbe, pid: number = process.pid): Claim {
  const path = markerPath(root, id)
  const mine: Marker = { pid, started: probe.started(pid) ?? '', target, at: new Date().toISOString() }
  mkdirSync(dirname(path), { recursive: true })

  if (!publishNew(path, mine)) {
    const existing = readMarker(root, id)
    if (existing && existing.pid !== pid && isLive(existing, probe) && (existing.transition !== undefined || existing.target === target)) return { ok: false, pid: existing.pid }
    writeJson(path, mine)
    sleepSync(CONFIRM_MS)
    const confirmed = readMarker(root, id)
    if (confirmed?.pid !== pid) return { ok: false, pid: confirmed?.pid ?? 0 }
  }

  const own = (): Marker | null => {
    const current = readMarker(root, id)
    return current?.pid === pid ? current : null
  }
  return {
    ok: true,
    lease: {
      beginTransition(transition) {
        const current = own()
        if (current) writeJson(path, { ...current, transition: { from: current.target, ...transition } })
      },
      retarget(next) {
        const current = own()
        if (current) writeJson(path, { pid: current.pid, started: current.started, target: next, at: current.at })
      },
      release() {
        if (own()) rmSync(path, { force: true })
      },
    },
  }
}

export function readAwaiting(root: string, id: string): Awaiting | null {
  const value = readJsonOrNull(awaitingPath(root, id)) as Partial<Awaiting> | null
  return value && typeof value.job === 'string' && Number.isFinite(value.period) ? value as Awaiting : null
}

export const writeAwaiting = (root: string, id: string, value: Awaiting): void => writeJson(awaitingPath(root, id), value)

export const clearAwaiting = (root: string, id: string): void => rmSync(awaitingPath(root, id), { force: true })

// Задание ревью фактически идёт: есть active-job.json без файла результата и с живым процессом (activeReview sidecar).
export function reviewJobActive(root: string, state: TaskState): boolean {
  const stage = currentStage(state)
  const review = stage && isDocumentStage(stage) ? state.reviews?.[stage] : undefined
  if (review?.status !== 'waiting') return false

  try {
    const { dir } = stateDirFor({ abs: review.draft, rel: relative(root, review.draft), cwd: root }, '.doc-review', 'doc_path')
    return activeReview(dir)?.id === review.jobId
  } catch {
    return false
  }
}

// Для обработчика сигнала в основном потоке после остановки worker-потока: снимает маркеры процесса, не зная идентификатора задачи.
export function releaseOwned(root: string, pid: number): void {
  const base = join(root, 'tmp', 'flow')
  if (!existsSync(base)) return

  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || readMarker(root, entry.name)?.pid !== pid) continue
    rmSync(markerPath(root, entry.name), { force: true })
  }
}
