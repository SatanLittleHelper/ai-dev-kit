import { readdirSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface Session { agent: 'claude' | 'codex' | 'opencode'; id: string }
interface Found { times: number[]; read: boolean }

const VARIABLES = [['opencode', 'OPENCODE_SESSION_ID'], ['codex', 'CODEX_THREAD_ID'], ['claude', 'CLAUDE_CODE_SESSION_ID']] as const
const STAMP = /"timestamp"\s*:\s*"([^"]+)"/

export function sessionOf(env: NodeJS.ProcessEnv): Session | null {
  const found = VARIABLES.find(([, name]) => env[name])
  return found ? { agent: found[0], id: env[found[1]]! } : null
}

const lines = (path: string): string[] => readFileSync(path, 'utf8').split('\n')

function files(root: string, match: (path: string) => boolean): string[] {
  try { return readdirSync(root, { recursive: true }).map(String).filter(match).map(path => join(root, path)) }
  catch { return [] }
}

const stamps = (path: string): number[] => lines(path).flatMap(line => {
  const time = Date.parse(STAMP.exec(line)?.[1] ?? '')
  return Number.isFinite(time) ? [time] : []
})

function history(path: string, id: string, pick: (row: Record<string, unknown>) => [unknown, number]): number[] {
  return lines(path).flatMap(line => {
    if (!line.includes(id)) return []
    try {
      const [session, time] = pick(JSON.parse(line) as Record<string, unknown>)
      return session === id && Number.isFinite(time) ? [time] : []
    } catch { return [] }
  })
}

function sources({ agent, id }: Session, home: string): (() => number[])[] {
  switch (agent) {
    case 'claude': return [
      ...files(join(home, '.claude', 'projects'), path => path.endsWith(`${id}.jsonl`) || (path.includes(`${id}${sep}subagents`) && path.endsWith('.jsonl'))).map(path => () => stamps(path)),
      () => history(join(home, '.claude', 'history.jsonl'), id, row => [row.sessionId, Number(row.timestamp)]),
    ]
    case 'codex': return [
      ...files(join(home, '.codex', 'sessions'), path => path.endsWith(`${id}.jsonl`)).map(path => () => stamps(path)),
      () => history(join(home, '.codex', 'history.jsonl'), id, row => [row.session_id, Number(row.ts) * 1000]),
    ]
    case 'opencode': return [() => {
      const db = new DatabaseSync(join(home, '.local', 'share', 'opencode', 'opencode.db'), { readOnly: true })
      try { return db.prepare('select time_created from session_message where session_id = ?').all(id).map(row => Number(row.time_created)) }
      finally { db.close() }
    }]
  }
}

export function sessionTimes(session: Session, home: string): Found {
  const times: number[] = []
  let read = false
  for (const source of sources(session, home)) {
    try {
      const found = source()
      read ||= found.length > 0
      times.push(...found)
    } catch {}
  }
  return { times, read }
}
