import type { Activity } from '../../../shared/activity.mts'
import { dayKey, minutesOf, pad, segments, subtract, union, workingMinutes } from './time.mts'
import type { Span, WorkCalendar } from './time.mts'

export type Part = 'development' | 'rework' | 'waiting'
export interface TimelinePull { number: number; createdAt: string; mergedAt: string; events: string[]; commits: { sha: string; date: string }[] | null }
export interface Timeline { key: string; pulls: TimelinePull[]; open: number[] }
export interface Entry { part: Part; minutes: number; started: string; comment: string }
const LABELS: Record<Part, string> = { development: 'разработка', rework: 'разбор замечаний', waiting: 'ожидание ревью' }

// Jira принимает только такой вид даты: без «Z» и без двоеточия в смещении.
export function jiraDate(iso: string): string {
  const date = new Date(iso)
  const offset = -date.getTimezoneOffset()
  const zone = `${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`
  return `${dayKey(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.000${zone}`
}

const COMMIT_GAP = 2 * 60 * 60_000
const LEAD_IN = 30

export interface PlanInput {
  timeline: Timeline
  activity: Activity
  existing: string[]
  calendar: WorkCalendar
  overrides: Partial<Record<Part, number>>
}

// Граница из самой поздней записи части: раньше неё работа уже учтена.
const boundaryOf = (existing: string[], key: string, part: Part): number => Math.max(0, ...existing
  .filter(comment => comment.startsWith(`kit: ${key}, ${LABELS[part]}, до `))
  .map(comment => Date.parse(comment.split(', до ')[1]))
  .filter(Number.isFinite))

const clip = (spans: Span[], from: number, to: number): Span[] => union(spans).map(([a, b]): Span => [Math.max(a, from), Math.min(b, to)]).filter(([a, b]) => b > a)

const commitDates = (pulls: TimelinePull[]): number[] => [...new Map(pulls.flatMap(pull => pull.commits ?? []).map(commit => [commit.sha, Date.parse(commit.date)])).values()]
  .sort((a, b) => a - b)

function estimateOf(pulls: TimelinePull[], after: number): number | null {
  if (pulls.some(pull => pull.commits === null)) return null
  const dates = commitDates(pulls).filter(date => date > after)
  if (!dates.length) return null
  const groups: Span[] = []
  for (const date of dates) {
    const last = groups.at(-1)
    if (last && date - last[1] <= COMMIT_GAP) last[1] = date
    else groups.push([date, date])
  }
  return minutesOf(groups) + groups.length * LEAD_IN
}

export function planWorklog({ timeline, activity, existing, calendar, overrides }: PlanInput) {
  const { key, pulls } = timeline
  const until = Math.max(...pulls.map(pull => Date.parse(pull.mergedAt)))
  const windows = pulls.map((pull): Span => [Date.parse(pull.createdAt), Date.parse(pull.mergedAt)])
  const inPulls = subtract(activity.spans, subtract(activity.spans, windows))
  const rework = union([...inPulls, ...pulls.flatMap(pull => segments(pull.events))])
  const since = (part: Part) => boundaryOf(existing, key, part)

  const estimate = estimateOf(pulls, since('development'))
  const counted = minutesOf(clip(subtract(activity.spans, windows), since('development'), until))
  const values: Record<Part, number> = {
    development: counted || (estimate ?? 0),
    rework: minutesOf(clip(rework, since('rework'), until)),
    waiting: workingMinutes(subtract(clip(windows, since('waiting'), until), rework), calendar),
  }
  const sources = { development: counted ? 'метки' : 'оценка', rework: 'метки и события ревью', waiting: 'события ревью' }

  // Обе первые даты берутся по всей задаче, иначе их нельзя сравнивать.
  const firstCommit = commitDates(pulls)[0]
  const warnings = [
    ...(counted ? [] : ['по меткам разработка равна нулю']),
    ...(firstCommit !== undefined && (activity.firstMark === undefined || activity.firstMark > firstCommit) ? ['первая метка позже первого коммита'] : []),
    ...(activity.unread ? ['у сессии не прочитался ни один источник'] : []),
    ...(activity.broken ? ['в хранилище есть нечитаемые строки'] : []),
  ]

  const entries: Entry[] = []
  const recorded: Part[] = []
  const missing: Part[] = []
  const started = pulls.map(pull => pull.createdAt).sort()[0]
  for (const part of ['development', 'rework', 'waiting'] as const) {
    if (since(part) >= until) {
      recorded.push(part)
      continue
    }
    const minutes = overrides[part] ?? values[part]
    if (minutes >= 1) entries.push({ part, minutes, started: jiraDate(started), comment: `kit: ${key}, ${LABELS[part]}, до ${new Date(until).toISOString()}` })
    else if (part === 'development') missing.push(part)
  }
  const note = 'Оценка по коммитам приблизительная: может и занижать, и завышать. Полнота учёта не гарантирована.'
  return { entries, recorded, missing, sources, estimate, note, warnings, firstMark: activity.firstMark, firstCommit }
}
