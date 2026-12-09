import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { dirname, join, posix } from 'node:path'
import { stripJsonc } from '../../kit/src/jsonc.mts'

export type Result = 'ok' | 'failed' | 'blocked' | 'needs-input'
export type Response = { result: Result } & Record<string, unknown>

export const ok = (data: object = {}): Response => ({ result: 'ok', ...data })
export const failed = (reason: string, data: object = {}): Response => ({ result: 'failed', reason, ...data })
export const blocked = (reason: string, data: object = {}): Response => ({ result: 'blocked', reason, ...data })
export const needsInput = (question: string, data: object = {}): Response => ({ result: 'needs-input', question, ...data })

export type Ready = { port: number } | { url: string } | { log: string }
export interface App { name: string; start: string; ready?: Ready }

export interface Testing {
  infraCheck?: string
  apps?: App[]
  surfaces?: { paths: string; kind: string }[]
  e2e?: { paths: string; command: string }[]
}

export interface Entry {
  name: string
  command: string
  pid: number
  pgid: number
  started?: string
  ports: number[]
  log: string
  owned: boolean
  stopped?: boolean
}

export interface State {
  startedAt: string
  run?: string
  planPath?: string
  reportPath?: string
  apps: Entry[]
}

export const STATE_FILE = 'tmp/test-run-state.json'
export const RUN_ID = /^\d{4}-\d{2}-\d{2}-\d{4}$/

export async function withRunLock(root: string, operation: () => Response | Promise<Response>): Promise<Response> {
  const lock = join(root, `${STATE_FILE}.lock`)
  mkdirSync(dirname(lock), { recursive: true })
  if (!artifactStat(root, 'tmp')?.isDirectory()) return blocked('Для состояния прогона нужен обычный каталог tmp.')
  try {
    mkdirSync(lock)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return blocked(`Прогон уже обрабатывается. Если команда была прервана, проверьте блокировку ${lock}.`)
    }
    throw error
  }
  try {
    return await operation()
  } finally {
    rmdirSync(lock)
  }
}

// Всегда как JSONC (project.json в Nx допускает комментарии): на обычном JSON stripJsonc ничего не меняет.
export const readJson = (file: string): any => {
  if (!existsSync(file)) return undefined
  try {
    return JSON.parse(stripJsonc(readFileSync(file, 'utf8')))
  } catch (error) {
    throw new Error(`Не читается ${file}: ${(error as Error).message}`)
  }
}

export const loadTesting = (root: string): Testing => ({
  ...readJson(join(root, '.claude/dev-conventions.json'))?.testing,
  ...readJson(join(root, '.claude/dev-conventions.local.json'))?.testing,
})

export function listApps(root: string, testing: Testing): App[] {
  if (testing.apps) return testing.apps
  const scripts = readJson(join(root, 'package.json'))?.scripts ?? {}
  return Object.keys(scripts)
    .filter(name => name.startsWith('start:'))
    .map(name => ({ name: name.slice('start:'.length), start: `npm run ${name}` }))
}

export const readState = (root: string): State | undefined => readJson(join(root, STATE_FILE))

export function writeState(root: string, state: State): void {
  const file = join(root, STATE_FILE)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.next`, `${JSON.stringify(state, null, 2)}\n`)
  renameSync(`${file}.next`, file)
}

export const repoRoot = (cwd: string): string =>
  spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).stdout?.trim() || cwd

export const portOpen = (port: number, host = 'localhost'): Promise<boolean> =>
  new Promise(resolve => {
    const socket = connect({ port, host })
    const finish = (open: boolean): void => {
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(2000, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** Время старта процесса: отличает наш процесс от занявшего тот же pid позже. */
export const startTime = (pid: number): string =>
  spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).stdout?.trim() ?? ''

const groupAlive = (pgid: number): boolean => {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function alive(entry: Entry): boolean {
  if (entry.started === undefined || !hasLiveGroup(entry)) return false
  // Пустое время: лидер уже вышел, но группа с его pgid жива — это наши потомки.
  const current = startTime(entry.pgid)
  return current === '' || current === entry.started
}

const hasLiveGroup = (entry: Entry): boolean =>
  entry.owned && !entry.stopped && Number.isSafeInteger(entry.pgid) && entry.pgid > 1 && groupAlive(entry.pgid)

export const unverifiedApps = (state?: State): string[] =>
  (state?.apps ?? []).filter(entry => entry.started === undefined && hasLiveGroup(entry)).map(entry => entry.name)

export const unverifiedReason = (apps: string[]): string =>
  `У записей нет времени запуска группы: ${apps.join(', ')}. Проверьте, кому принадлежат эти процессы, прежде чем останавливать их.`

/** Файлы прогона лежат только в tmp/ и в папках шагов роадмапа. */
export function isRunDocument(path: unknown, suffix: '-test-plan.md' | '-test-report.md'): path is string {
  return typeof path === 'string' && path === posix.normalize(path) && path.endsWith(suffix) && /^(tmp\/|docs\/[^/]+\/steps\/[^/]+\/)/.test(path)
}

export function artifactStat(root: string, target: string) {
  const path = join(realpathSync(root), target)
  const parent = dirname(path)
  if (!existsSync(parent) || realpathSync(parent) !== parent) return undefined
  return lstatSync(path, { throwIfNoEntry: false })
}

export const reportPathFor = (planPath: string): string =>
  planPath.replace(/^tmp\/test-plans\//, 'tmp/reports/').replace(/-test-plan\.md$/, '-test-report.md')

export const runId = (now = new Date()): string => {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
}
