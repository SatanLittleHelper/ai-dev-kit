import { dayKey, minutesOf, pad, segments, subtract, union, workingMinutes } from './time.mts'
import type { Span, WorkCalendar } from './time.mts'

export type Part = 'development' | 'rework' | 'waiting'
export interface TimelinePull { number: number; createdAt: string; mergedAt: string; events: string[] }
export interface Timeline { key: string; pulls: TimelinePull[]; open: number[] }
export interface Entry { part: Part; minutes: number; started: string; comment: string }
export interface PlanInput {
  timeline: Timeline
  existing: string[]
  calendar: WorkCalendar
  overrides: Partial<Record<Part, number>>
}

const LABELS: Record<Part, string> = { development: 'разработка', rework: 'разбор замечаний', waiting: 'ожидание ревью' }

// Jira принимает только такой вид даты: без «Z» и без двоеточия в смещении.
export function jiraDate(iso: string): string {
  const date = new Date(iso)
  const offset = -date.getTimezoneOffset()
  const zone = `${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`
  return `${dayKey(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.000${zone}`
}

// Комментарии уже сделанных записей этой части.
const written = (existing: string[], key: string, part: Part): string[] => existing.filter(comment => comment.startsWith(`kit: ${key}, ${LABELS[part]}`))

const pullsIn = (comments: string[]): Set<number> => new Set(comments.flatMap(comment => Array.from(comment.matchAll(/#(\d+)/g), match => Number(match[1]))))

function computed(part: 'rework' | 'waiting', pulls: TimelinePull[], calendar: WorkCalendar): number {
  const rework = union(pulls.flatMap(pull => segments(pull.events)))
  if (part === 'rework') return minutesOf(rework)
  const open = pulls.map((pull): Span => [Date.parse(pull.createdAt), Date.parse(pull.mergedAt)])
  return workingMinutes(subtract(open, rework), calendar)
}

export function planWorklog({ timeline, existing, calendar, overrides }: PlanInput): { entries: Entry[]; recorded: Part[]; missing: Part[] } {
  const { key, pulls } = timeline
  const entries: Entry[] = []
  const recorded: Part[] = []
  const missing: Part[] = []
  const first = pulls.map(pull => pull.createdAt).sort()[0]

  for (const part of ['development', 'rework', 'waiting'] as const) {
    const own = written(existing, key, part)
    const logged = pullsIn(own)
    const fresh = pulls.filter(pull => !logged.has(pull.number))
    if (part === 'development' ? own.length > 0 : fresh.length === 0) {
      recorded.push(part)
      continue
    }
    const minutes = part === 'development' ? overrides.development : overrides[part] ?? computed(part, fresh, calendar)
    if (minutes === undefined) {
      missing.push(part)
      continue
    }
    if (minutes < 1) continue
    const suffix = part === 'development' ? '' : `, PR ${fresh.map(pull => `#${pull.number}`).join(',')}`
    entries.push({ part, minutes, started: jiraDate(first), comment: `kit: ${key}, ${LABELS[part]}${suffix}` })
  }

  return { entries, recorded, missing }
}
