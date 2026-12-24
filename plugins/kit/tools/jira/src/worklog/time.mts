export type Span = [number, number]

const MINUTE = 60_000
const REWORK_GAP = 60 * MINUTE
const DAY_CAP = 480

export interface WorkCalendar { from: number; to: number; nonWorkingDays: ReadonlySet<string> }

export function segments(events: string[]): Span[] {
  const result: Span[] = []
  for (const time of events.map(event => Date.parse(event)).filter(Number.isFinite).sort((a, b) => a - b)) {
    const last = result.at(-1)
    if (last && time - last[1] <= REWORK_GAP) last[1] = time
    else result.push([time, time])
  }
  return result.filter(([from, to]) => to > from)
}

export function union(spans: Span[]): Span[] {
  const result: Span[] = []
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1)
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else result.push([from, to])
  }
  return result
}

export function subtract(spans: Span[], holes: Span[]): Span[] {
  return union(holes).reduce((left, [start, end]) => left.flatMap(([from, to]): Span[] => [
    [from, Math.min(to, start)],
    [Math.max(from, end), to],
  ].filter(([a, b]) => b > a) as Span[]), union(spans))
}

export const minutesOf = (spans: Span[]): number => Math.round(spans.reduce((sum, [from, to]) => sum + to - from, 0) / MINUTE)

export const pad = (value: number): string => String(value).padStart(2, '0')
export const dayKey = (day: Date): string => `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`

export function workingMinutes(spans: Span[], { from, to, nonWorkingDays }: WorkCalendar): number {
  const days = new Map<string, number>()
  for (const [start, end] of union(spans)) {
    const first = new Date(start)
    for (let day = new Date(first.getFullYear(), first.getMonth(), first.getDate()); day.getTime() < end; day.setDate(day.getDate() + 1)) {
      const key = dayKey(day)
      if (day.getDay() === 0 || day.getDay() === 6 || nonWorkingDays.has(key)) continue
      const open = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, from).getTime()
      const close = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, to).getTime()
      const overlap = Math.min(end, close) - Math.max(start, open)
      if (overlap > 0) days.set(key, (days.get(key) ?? 0) + overlap)
    }
  }
  return Math.round([...days.values()].reduce((sum, value) => sum + Math.min(value / MINUTE, DAY_CAP), 0))
}
