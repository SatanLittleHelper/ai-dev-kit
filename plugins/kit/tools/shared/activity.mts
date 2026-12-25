import { appendFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sessionOf, sessionTimes } from './session-times.mts'

const GAP = 15 * 60_000

export interface Activity { spans: [number, number][]; firstMark?: number; unread: boolean; broken: boolean }
interface Mark { at: number; key: string }
interface Store { marks: Mark[]; times: Set<number>; read: boolean; broken: boolean }

const directory = (home: string, env: NodeJS.ProcessEnv): string => env.KIT_ACTIVITY_DIR || join(home, '.config', 'ai-dev-kit', 'activity')

export const keyFromText = (text: string): string | undefined => /[A-Z][A-Z0-9_]*-\d+/.exec(text)?.[0]

function load(path: string): Store {
  const store: Store = { marks: [], times: new Set(), read: false, broken: false }
  let text = ''
  try { text = readFileSync(path, 'utf8') }
  catch (error) {
    store.broken = (error as NodeJS.ErrnoException).code !== 'ENOENT'
    return store
  }
  for (const line of text.split('\n').filter(Boolean)) {
    try {
      const row = JSON.parse(line) as { at?: number; key?: string; times?: number[]; read?: boolean }
      if (!Number.isFinite(row.at) || typeof row.key !== 'string' || !Array.isArray(row.times) || !row.times.every(Number.isFinite)) throw new Error('поля')
      store.marks.push({ at: row.at!, key: row.key })
      for (const time of row.times) store.times.add(time)
      store.read ||= row.read === true
    } catch { store.broken = true }
  }
  return store
}

export function recordMark({ env, home, key, now }: { env: NodeJS.ProcessEnv; home: string; key: string; now: Date }): void {
  const session = sessionOf(env)
  if (!session) return
  // Учёт времени не должен ломать команду, ради которой его вызвали.
  try {
    const path = join(directory(home, env), `${session.agent}-${session.id.replace(/[^\w-]/g, '_')}.jsonl`)
    const known = load(path).times
    const { times, read } = sessionTimes(session, home)
    const fresh = [...new Set(times)].filter(time => !known.has(time))
    mkdirSync(directory(home, env), { recursive: true })
    // Перевод строки и перед записью: после оборванной строки новая не приклеится к ней.
    appendFileSync(path, `\n${JSON.stringify({ at: now.getTime(), key, times: fresh, read })}\n`)
  } catch {}
}

export function readActivity(home: string, key: string, env: NodeJS.ProcessEnv = {}): Activity {
  const result: Activity = { spans: [], unread: false, broken: false }
  let names: string[] = []
  try { names = readdirSync(directory(home, env)) }
  catch (error) {
    result.broken = (error as NodeJS.ErrnoException).code !== 'ENOENT'
    return result
  }
  for (const name of names) {
    const store = load(join(directory(home, env), name))
    result.broken ||= store.broken
    const marks = store.marks.sort((a, b) => a.at - b.at)
    const own = marks.filter(mark => mark.key === key)
    if (!own.length) continue
    result.unread ||= !store.read
    result.firstMark = Math.min(result.firstMark ?? own[0].at, own[0].at)
    const points = [...new Set([...store.times, ...marks.map(mark => mark.at)])].sort((a, b) => a - b)
    for (let index = 1; index < points.length; index += 1) {
      const [from, to] = [points[index - 1], points[index]]
      const owner = marks.findLast(mark => mark.at <= from) ?? marks[0]
      if (to - from <= GAP && owner.key === key) result.spans.push([from, to])
    }
  }
  return result
}
