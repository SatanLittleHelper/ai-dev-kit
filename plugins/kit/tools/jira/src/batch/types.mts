import { CliError, EXIT } from '../errors.mts'
// Типы пакетного создания подзадач: manifest, снимок текста, устойчивое состояние и отчёт.
// Инструмент jira не делает кросс-импортов к roadmap (см. config.mts), поэтому собственные определения.

export type BatchStatus = 'queued' | 'submitting' | 'created' | 'confirmed-absent' | 'unknown'
export type ParentCheck = 'pending' | 'match' | 'mismatch' | 'unknown'

// Неизменяемый снимок отправленного текста одного пункта.
export interface BatchSnapshot {
  title: string
  body: string
}

// Одна зафиксированная попытка отправить пункт.
export interface BatchAttempt {
  fingerprint: string
  snapshot: BatchSnapshot
  jira: string
  project: string
  type: string
  parent: string
  startedAt: string
  status: BatchStatus
  key?: string
  reason?: string
}

export interface BatchItem {
  step: string
  titleFile: string
  bodyFile: string
  parent: string
  status: BatchStatus
  key?: string
  url?: string
  reason?: string
  manualKey?: boolean
  rejectedKeys?: string[]
  parentCheck: ParentCheck
  roadmapWritten: boolean
  attempts: BatchAttempt[]
  snapshot?: BatchSnapshot
}

// Устойчивое состояние пакета на диске.
export interface BatchState {
  id: string
  roadmap: string
  jira: string
  fingerprint: string
  projectRoot: string
  project: string
  type: string
  parent: string
  updatedAt: string
  // Оригинальный разобранный manifest: без него resume <id> (без --manifest) не может восстановить снимок.
  manifest: BatchManifest
  items: BatchItem[]
}

// Разобранный manifest: внешний вид + снимки текстов и контекст активного профиля Jira.
export interface BatchManifestItem {
  step: string
  titleFile: string
  bodyFile: string
  title: string
  body: string
}

export interface BatchManifest {
  id: string
  roadmap: string
  jira: string
  projectRoot: string
  project: string
  type: string
  parent: string
  // Номер следующей попытки; входит в fingerprint, чтобы состав после --absent требовал нового подтверждения.
  attemptNumber: number
  items: BatchManifestItem[]
}

// Внешний JSON-файл manifest, который читают inspect/create с диска.
export interface ExternalManifest {
  id: string
  roadmap: string
  project: string
  type: string
  parent: string
  items: { step: string; titleFile: string; bodyFile: string }[]
}

export interface PreflightResult {
  fingerprint: string
  project: string
  requestedType: string
  availableTypes: string[]
  parent: string
  route: 'create-dialog' | 'parent-action'
}

export interface CreatedResult {
  key: string
  url: string
}

export type CreateResult =
  | { kind: 'created'; key: string; url: string }
  | { kind: 'confirmed-absent'; reason: string }
  | { kind: 'unknown'; reason?: string }

export interface BatchDependencies {
  checkTicket?(projectRoot: string, roadmap: string, step: string, key?: string): void
  withSession?<T>(action: () => Promise<T>): Promise<T>
  inspect(manifest: BatchManifest): Promise<PreflightResult>
  create(item: BatchItem, snapshot: BatchSnapshot, onCreated: (result: CreatedResult) => Promise<void>): Promise<CreateResult>
  verifyParent(key: string, parent: string): Promise<'match' | 'mismatch' | 'unknown'>
  writeTicket(projectRoot: string, roadmap: string, step: string, key: string): Promise<void>
}

export type BatchReportEntry =
  | { step: string; key: string; url: string; parent?: string; parentCheck?: ParentCheck; reason?: string }
  | { step: string; reason: string; status?: BatchStatus }
  | { queued: string[] }

export interface BatchReport {
  result: 'completed' | 'stopped' | 'needs-confirmation'
  stoppedAt?: string
  report: BatchReportEntry[]
  fingerprint?: string
}

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export const now = (): string => new Date().toISOString()

// Reservation того же шага другим живым процессом: бросается наружу processBatch и маппится CLI в код 4.
export class ReservationConflict extends CliError {
  step: string
  constructor(step: string) {
    super(`Шаг ${step} зарезервирован другим процессом или пакетом.`, EXIT.LOCKED, 'batch')
    this.name = 'ReservationConflict'
    this.step = step
  }
}
