import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { acquireClaim } from '../../shared/process-lock.mts'
import { CliError } from './errors.mts'

export type Git = (cwd: string, args: string[]) => { status: number; stdout: string }

export const realGit: Git = (cwd, args) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  return { status: result.status ?? 128, stdout: result.stdout ?? '' }
}

export interface Entry {
  nodeId: string
  kind: 'page' | 'node'
  version?: string
  fetchedAt: string
  document: any
  styles: Record<string, { name: string }>
}

export const safe = (value: string): string => value.replace(/[^A-Za-z0-9]/g, '-')

// Один кэш на все worktree: он лежит в основном чекауте.
export function baseDir(cwd: string, git: Git = realGit): string {
  const common = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return common.status === 0 ? dirname(common.stdout.trim()) : cwd
}

export const cacheDir = (base: string): string => join(base, 'tmp', 'figma')

export function protect(base: string, git: Git = realGit): void {
  if (git(base, ['rev-parse', '--git-dir']).status !== 0) return
  const refuse = (reason: string) => new CliError(`Макеты нельзя сохранять: ${reason}.`, 'unprotected', 2)
  const ignored = () => git(base, ['check-ignore', '-q', 'tmp/figma/key/entry.json']).status === 0
  if (git(base, ['ls-files', 'tmp/figma']).stdout.trim()) throw refuse('файлы в tmp/figma уже отслеживаются Git')
  if (ignored()) return
  const file = resolve(base, git(base, ['rev-parse', '--git-path', 'info/exclude']).stdout.trim())
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, '\n/tmp/figma/\n')
  if (!ignored()) throw refuse('tmp/figma не игнорируется Git: добавьте /tmp/figma/ в .gitignore')
}

export function write(path: string, data: string | Buffer): void {
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(`${path}.tmp`, data)
    renameSync(`${path}.tmp`, path)
  } catch (error) {
    throw new CliError(`Не удалось записать ${path}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}.`, 'cache')
  }
}

const readJson = <T>(path: string, fallback: T): T => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback

export function lock(dir: string): () => void {
  try {
    return acquireClaim(join(dir, 'lock'), pid => new CliError(`Кэш Figma занят другим процессом (PID ${pid}).`, 'busy'))
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError(`Не удалось записать кэш ${dir}: ${(error as NodeJS.ErrnoException).code}.`, 'cache')
  }
}

export const files = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(item => item.isDirectory()).map(item => item.name).sort() : []

export const indexPath = (dir: string, key: string): string => join(dir, key, 'index.json')
export const readIndex = (dir: string, key: string): any => readJson(indexPath(dir, key), undefined)

// Самые новые записи идут первыми: при пересечении выигрывает скачанная позже.
export function entries(dir: string, key: string): Entry[] {
  const folder = join(dir, key, 'entries')
  if (!existsSync(folder)) return []
  return readdirSync(folder).filter(name => name.endsWith('.json'))
    .map(name => readJson<Entry>(join(folder, name), undefined as never))
    .sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt))
}

export const saveEntry = (dir: string, key: string, entry: Entry): void =>
  write(join(dir, key, 'entries', `${safe(entry.nodeId)}.json`), JSON.stringify(entry))

// Картинка годится, пока не изменились ни версия, ни описание узла; без версии — только для той же скачанной записи.
export const renderPath = (dir: string, key: string, node: { id: string }, entry: { version?: string; fetchedAt: string }, format: string): string =>
  join(dir, key, 'renders', `${safe(node.id)}@${safe(entry.version ?? `current-${entry.fetchedAt}`)}-${createHash('sha256').update(JSON.stringify(node)).digest('hex').slice(0, 12)}.${format}`)
export const clear = (dir: string, key?: string): void => {
  for (const name of key ? [safe(key)] : files(dir)) rmSync(join(dir, name), { recursive: true, force: true })
}

export function spend(dir: string, now: Date): void {
  const path = join(dir, 'requests.json')
  write(path, JSON.stringify([...readJson<string[]>(path, []), now.toISOString()].slice(-500)))
}

export const spent = (dir: string, now: Date): number =>
  readJson<string[]>(join(dir, 'requests.json'), []).filter(at => at.slice(0, 7) === now.toISOString().slice(0, 7)).length
