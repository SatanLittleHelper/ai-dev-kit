import { codeAround } from './filter-patch.mts'

export interface Annotation {
  id: string
  filePath?: string
  lineStart?: number
  lineEnd?: number
  side?: 'new' | 'old'
  scope?: string
  text?: string
  suggestedCode?: string
  originalCode?: string
  source?: string
}

export type Source = 'claude' | 'claude-context' | 'reviewer'

export interface Out {
  source: Source
  filePath: string
  lineStart: number
  lineEnd: number
  side: 'new' | 'old'
  text: string
}

export interface WatchItem {
  id: string
  filePath: string
  lineStart: number
  lineEnd: number
  side: 'new' | 'old'
  text: string
  code: string
}

export interface SessionIo {
  sessionHttp?(method: string, url: string, body?: string): Promise<{ status: number; text: string }>
  sleep?(ms: number): Promise<void>
}

const POLL_MS = 1000
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]']

// Сессия Plannotator всегда локальная: чужой адрес не принимаем, чтобы не отправлять код наружу.
export function loopbackBase(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`--url: «${url}» не адрес`)
  }
  if (!LOOPBACK.includes(parsed.hostname)) throw new Error('--url: допустим только локальный адрес сессии Plannotator (localhost)')
  return parsed.origin
}

async function request(io: SessionIo, method: string, url: string, body?: string): Promise<string> {
  if (!io.sessionHttp) throw new Error('сессия Plannotator недоступна: нет сетевого доступа')
  try {
    const response = await io.sessionHttp(method, url, body)
    if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`)
    return response.text
  } catch (error) {
    throw new Error(`сессия Plannotator недоступна: ${(error as Error).message}`)
  }
}

const FORMAT_CHANGED = 'формат ответа Plannotator изменился (проверено на 0.29.25)'

export interface Draft {
  codeAnnotations: Annotation[]
  draftGeneration: number
}

// Запись seen-файла: аннотация ревьюера, просмотренная watch'ем (без кода из патча).
export interface SeenEntry {
  id: string
  filePath: string
  lineStart: number
  lineEnd: number
  side: 'new' | 'old'
  text: string
}

const isSeenEntry = (value: unknown): value is SeenEntry => {
  const entry = value as SeenEntry | null
  return typeof entry === 'object' && entry !== null && typeof entry.id === 'string' && typeof entry.filePath === 'string' &&
    Number.isInteger(entry.lineStart) && Number.isInteger(entry.lineEnd) && (entry.side === 'new' || entry.side === 'old') && typeof entry.text === 'string'
}

// Мусор или старый формат (массив id) читаются как пустой seen: совместимость не нужна (скилл удаляет файлы прошлой сессии).
export function parseSeen(text: string): SeenEntry[] {
  try {
    const parsed = JSON.parse(text) as unknown
    return Array.isArray(parsed) ? parsed.filter(isSeenEntry) : []
  } catch {
    return []
  }
}

// Черновик авторитетен: seen дополняет его аннотациями, которые исчезли из черновика (отвеченные вопросы).
export function mergeSeen(draft: Annotation[], seen: SeenEntry[]): Annotation[] {
  const known = new Set(draft.map(annotation => annotation.id))
  return [...draft, ...seen.filter(entry => !known.has(entry.id)).map(entry => ({ id: entry.id, filePath: entry.filePath, lineStart: entry.lineStart, lineEnd: entry.lineEnd, side: entry.side, text: entry.text }))]
}

// Seen-запись из item'а watch: те же поля без `code` (код вокруг строк нужен агенту в ответе, но не в хранилище).
export const toSeenEntry = (item: WatchItem): SeenEntry =>
  ({ id: item.id, filePath: item.filePath, lineStart: item.lineStart, lineEnd: item.lineEnd, side: item.side, text: item.text })

export async function readDraft(io: SessionIo, base: string): Promise<Draft> {
  const text = await request(io, 'GET', `${base}/api/draft`)
  // Пока черновика нет, Plannotator отвечает 204 и пустым телом: это «аннотаций нет».
  if (text.trim() === '') return { codeAnnotations: [], draftGeneration: 0 }
  let parsed: { codeAnnotations?: unknown; draftGeneration?: unknown }
  try {
    parsed = JSON.parse(text) as typeof parsed
  } catch {
    throw new Error(FORMAT_CHANGED)
  }
  if (!Array.isArray(parsed.codeAnnotations)) throw new Error(FORMAT_CHANGED)
  return { codeAnnotations: parsed.codeAnnotations as Annotation[], draftGeneration: typeof parsed.draftGeneration === 'number' ? parsed.draftGeneration : 0 }
}

export async function postAnnotation(io: SessionIo, base: string, out: Out): Promise<void> {
  await request(io, 'POST', `${base}/api/external-annotations`, JSON.stringify({ source: out.source, ...(out.source === 'claude-context' ? { role: 'context' } : {}), type: 'comment', scope: 'line', filePath: out.filePath, lineStart: out.lineStart, lineEnd: out.lineEnd, side: out.side, text: out.text }))
}

// Вопрос ревьюера к агенту: своя аннотация (без source), с номерами строк и без предложения кода.
export const isQuestion = (annotation: Annotation): boolean =>
  annotation.source === undefined && annotation.suggestedCode === undefined && typeof annotation.filePath === 'string' &&
  typeof annotation.lineStart === 'number' && typeof annotation.lineEnd === 'number'

// Ждёт до `waitSec` секунд новых вопросов и возвращает их; просмотренные ведёт seen-файл (cli), куда watch пишет полные items.
export async function watchOnce(io: SessionIo, base: string, patch: string, seen: Set<string>, waitSec: number, saveSnapshot?: (draft: Draft) => void): Promise<WatchItem[]> {
  const polls = Math.max(0, Math.floor((waitSec * 1000) / POLL_MS))
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  for (let poll = 0; ; poll++) {
    const draft = await readDraft(io, base)
    saveSnapshot?.(draft)
    const fresh = draft.codeAnnotations.filter(annotation => isQuestion(annotation) && !seen.has(annotation.id))
    if (fresh.length > 0 || poll >= polls) {
      return fresh.map((annotation): WatchItem => {
        const side = annotation.side ?? 'new'
        const filePath = annotation.filePath as string
        const lineStart = annotation.lineStart as number
        const lineEnd = annotation.lineEnd as number
        return { id: annotation.id, filePath, lineStart, lineEnd, side, text: annotation.text ?? '', code: codeAround(patch, filePath, side, lineStart, lineEnd) }
      })
    }
    await sleep(POLL_MS)
  }
}

export const CONTEXT_NOTE_PREFIX = 'Ваш прошлый комментарий:'

const MESSAGE_TAIL = /\n+Treat the findings above[\s\S]*$/
const MESSAGE_FILE = /^## (.+)$/
const MESSAGE_LINE = /^### Lines? (\d+)(?:\s*[-–]\s*(\d+))?(?:\s*\((new|old)\))?\s*$/

// Итоговое сообщение Plannotator (`{decision, message}` в stdout фоновой команды) хранит все аннотации ревьюера в тексте:
// после вердикта сервер сессии закрыт, а слепок `watch` мог устареть. Берём оттуда то, что слепок не сохранил.
// В тексте нет `source`, поэтому подложенный контекст прошлого ревью (`seedOf`) отсеиваем по префиксу.
export function annotationsFromMessage(output: string): Annotation[] {
  const decisionLine = output.split('\n').reverse().find(line => line.startsWith('{"decision"'))
  let message = output
  if (decisionLine !== undefined) {
    try {
      const parsed = JSON.parse(decisionLine) as { message?: unknown }
      if (typeof parsed.message === 'string') message = parsed.message
    } catch {
      message = output
    }
  }
  const annotations: Annotation[] = []
  let filePath: string | undefined
  let current: Annotation | undefined
  let text: string[] = []
  const flush = (): void => {
    if (current !== undefined) annotations.push({ ...current, text: text.join('\n').trim() })
    current = undefined
    text = []
  }
  for (const line of message.replace(MESSAGE_TAIL, '').split('\n')) {
    const file = MESSAGE_FILE.exec(line)
    const range = MESSAGE_LINE.exec(line)
    if (file) {
      flush()
      filePath = file[1]
    } else if (range && filePath !== undefined) {
      flush()
      const lineStart = Number(range[1])
      current = { id: `message-${annotations.length}`, filePath, lineStart, lineEnd: range[2] === undefined ? lineStart : Number(range[2]), side: range[3] === 'old' ? 'old' : 'new' }
    } else if (line.startsWith('### ') && filePath !== undefined) {
      flush()
      current = { id: `message-${annotations.length}`, filePath, scope: 'file' }
    } else if (current !== undefined) {
      text.push(line)
    }
  }
  flush()
  return annotations.filter(annotation => annotation.text !== '' && !annotation.text?.startsWith(CONTEXT_NOTE_PREFIX))
}

export interface DraftComment {
  path: string
  line: number
  endLine?: number
  side: 'new' | 'old'
  body: string
}

export interface Collected {
  comments: DraftComment[]
  unattached: Array<{ filePath: string; text: string }>
  carried: Out[]
  // >1 публикуемого комментария → согласование вынести документом через `brief`, а не списком в чат.
  briefNeeded: boolean
}

// Порог брифа держим в коде, чтобы проза скилла не пересчитывала его руками.
export const BRIEF_THRESHOLD = 1

const FENCE = '`'.repeat(3)

function bodyOf(annotation: Annotation): string {
  const parts = [annotation.text ?? '']
  if (annotation.suggestedCode !== undefined) {
    parts.push(`Было:\n${FENCE}\n${annotation.originalCode ?? ''}\n${FENCE}\nСтало:\n${FENCE}\n${annotation.suggestedCode}\n${FENCE}`)
  }
  return parts.filter(part => part !== '').join('\n\n')
}

// Комментарии ревьюера: свои аннотации (без source) и перенесённые (`reviewer`); пояснения агента и подложенный контекст в PR не идут.
export function collectFrom(annotations: Annotation[]): Collected {
  const collected: Collected = { comments: [], unattached: [], carried: [], briefNeeded: false }
  for (const annotation of annotations) {
    if (annotation.source !== undefined && annotation.source !== 'reviewer') continue
    const filePath = annotation.filePath ?? ''
    const { lineStart, lineEnd } = annotation
    const body = bodyOf(annotation)
    if (typeof lineStart !== 'number' || typeof lineEnd !== 'number') {
      collected.unattached.push({ filePath, text: body })
      continue
    }
    const side = annotation.side ?? 'new'
    collected.comments.push({ path: filePath, line: lineStart, ...(lineEnd !== lineStart ? { endLine: lineEnd } : {}), side, body })
    collected.carried.push({ source: 'reviewer', filePath, lineStart, lineEnd, side, text: body })
  }
  collected.briefNeeded = collected.comments.length > BRIEF_THRESHOLD
  return collected
}
