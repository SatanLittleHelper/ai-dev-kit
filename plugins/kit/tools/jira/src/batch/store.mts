import { acquireClaim } from '../../../shared/process-lock.mts'
// Проверка manifest, fingerprint и атомарное чтение/запись состояния пакета; блокировки.
// Состояние лежит под общим корнем проекта в tmp/reports/jira-roadmap-batches/, ключуется id пакета.
// Атомарная запись повторяет принципы roadmap/src/state.mts (openSync 'wx' + renameSync + unlinkSync),
// но без кросс-импорта: jira — самостоятельный инструмент.
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CliError, EXIT } from '../errors.mts'
import { isIssueKey } from '../issue-key.mts'
import { ReservationConflict } from './types.mts'
import type { BatchManifest, BatchSnapshot, BatchState } from './types.mts'

const BATCHES = join('tmp', 'reports', 'jira-roadmap-batches')

export const batchesDir = (projectRoot: string): string => join(projectRoot, BATCHES)

function identifier(id: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) throw new Error('Недопустимый идентификатор пакета или роадмапа.')
  return id
}

export const batchPath = (projectRoot: string, id: string): string => join(batchesDir(projectRoot), identifier(id) + '.json')

async function runLocked<T>(path: string, action: () => Promise<T>, busy: (pid: number) => Error): Promise<T> {
  const release = acquireClaim(path, busy)
  try { return await action() } finally { release() }
}

export function readBatch(path: string): BatchState {
  return JSON.parse(readFileSync(path, 'utf8')) as BatchState
}

export function writeBatch(path: string, state: BatchState): void {
  state.updatedAt = new Date().toISOString()
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${randomUUID()}.tmp`
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, JSON.stringify(state, null, 2))
    } finally {
      closeSync(fd)
    }
    renameSync(temp, path)
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch (cleanup) {
      if ((cleanup as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    throw error
  }
}

// Блокировка самого пакета на время последовательной обработки.
export function withBatchLock<T>(path: string, action: () => Promise<T>): Promise<T> {
  return runLocked(`${path}.lock`, action, pid => new CliError(`Пакет занят другим процессом (PID ${pid}).`, EXIT.LOCKED, 'batch'))
}

function reservationKey(roadmap: string, step: string): string {
  return createHash('sha256').update(`${roadmap}\u0000${step}`).digest('hex').slice(0, 32)
}

// Устойчивая reservation конкретного (roadmap, step): живой владелец блокирует POST, мёртвый снимается recovery lock'ом.
export function withStepReservation<T>(projectRoot: string, roadmap: string, step: string, action: () => Promise<T>): Promise<T> {
  const file = join(batchesDir(projectRoot), `res-${reservationKey(roadmap, step)}.lock`)
  return runLocked(file, action, () => new ReservationConflict(step))
}

export function snapshotManifestItem(manifest: BatchManifest, step: string): BatchSnapshot {
  const item = manifest.items.find(candidate => candidate.step === step)
  if (!item) throw new Error(`Manifest не содержит шаг ${step}.`)
  return { title: item.title, body: item.body }
}

// Один fingerprint привязывает preflight, подтверждение и отправку: instance + проект + тип + родитель
// + упорядоченные пункты (шаг, заголовок, описание) + номер следующей попытки.
export function fingerprintBatch(manifest: BatchManifest): string {
  const canonical = JSON.stringify({
    id: manifest.id, roadmap: manifest.roadmap,
    jira: manifest.jira,
    project: manifest.project,
    type: manifest.type,
    parent: manifest.parent,
    attemptNumber: manifest.attemptNumber,
    items: manifest.items.map(item => [item.step, item.title, item.body]),
  })
  return createHash('sha256').update(canonical).digest('hex')
}

// Внешний JSON manifest -> внутренний BatchManifest с зачитанными текстами.
// Чтение текстов — ровно один раз в неизменяемый снимок (см. inspect).
export function loadManifest(
  text: string,
  context: { jira: string; projectRoot: string; readFile: (path: string) => string },
  attemptNumber = 1,
): BatchManifest {
  const raw = JSON.parse(text) as {
    id?: unknown; roadmap?: unknown; project?: unknown; type?: unknown; parent?: unknown
    items?: unknown
  }
  const required = (value: unknown, name: string): string => {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`В manifest нет поля ${name}.`)
    return value
  }
  if (!Array.isArray(raw.items) || !raw.items.length) throw new Error('В manifest нет пунктов items.')
  const items = raw.items.map(entry => {
    const item = entry as { step?: unknown; titleFile?: unknown; bodyFile?: unknown }
    const step = required(item.step, 'items.step')
    const titleFile = required(item.titleFile, `items[${step}].titleFile`)
    const bodyFile = required(item.bodyFile, `items[${step}].bodyFile`)
    const title = context.readFile(titleFile).trim()
    if (!title) throw new Error(`Файл названия ${titleFile} пуст.`)
    const body = context.readFile(bodyFile).trimEnd()
    if (!body.trim()) throw new Error(`Пустое описание ${step}.`)
    return { step, titleFile, bodyFile, title, body }
  })
  if (new Set(items.map(item => item.step)).size !== items.length) throw new Error('Manifest содержит повторяющийся шаг.')
  const project = required(raw.project, 'project')
  const parent = required(raw.parent, 'parent')
  if (!isIssueKey(parent) || !parent.startsWith(project + '-')) throw new Error('Ключ родителя должен принадлежать выбранному проекту.')
  return {
    id: identifier(required(raw.id, 'id')),
    roadmap: identifier(required(raw.roadmap, 'roadmap')),
    jira: context.jira,
    projectRoot: context.projectRoot,
    project: required(raw.project, 'project'),
    type: required(raw.type, 'type'),
    parent: required(raw.parent, 'parent'),
    attemptNumber,
    items,
  }
}

// Начальное состояние из manifest: все пункты queued с одним снимком; используется create и фикстурами.
export function stateFromManifest(manifest: BatchManifest, fingerprint: string): BatchState {
  return {
    id: manifest.id,
    roadmap: manifest.roadmap,
    jira: manifest.jira,
    fingerprint,
    projectRoot: manifest.projectRoot,
    project: manifest.project,
    type: manifest.type,
    parent: manifest.parent,
    updatedAt: new Date().toISOString(),
    manifest,
    items: manifest.items.map(item => ({
      step: item.step,
      titleFile: item.titleFile,
      bodyFile: item.bodyFile,
      parent: manifest.parent,
      status: 'queued' as const,
      parentCheck: 'pending' as const,
      roadmapWritten: false,
      attempts: [],
      snapshot: { title: item.title, body: item.body },
    })),
  }
}
