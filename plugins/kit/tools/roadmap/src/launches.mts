import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { acquireClaim } from '../../shared/process-lock.mts'
import { requireGit } from './git.mts'
import { writeFileAtomic, writeIfUnchanged } from './state.mts'
import type { Runner } from './types.mts'

export interface Launch {
  roadmap: string
  id: string
  branch: string
  path: string
  backend: 'orca' | 'git'
  launchedAt: string
}

interface Hooks { beforeWrite?(): void }

const FILE_NAME = 'roadmap-launches.json'

export function commonDir(run: Runner, root: string): string {
  return requireGit(run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root }), 'Не удалось определить общий каталог git')
}

export const launchesFile = (run: Runner, root: string): string => join(commonDir(run, root), FILE_NAME)

export function mainCheckout(run: Runner, root: string): string {
  const dir = commonDir(run, root)
  return basename(dir) === '.git' ? dirname(dir) : dir
}

function parseLaunches(text: string): Launch[] {
  if (!text.trim()) return []
  const value: unknown = JSON.parse(text)
  if (!Array.isArray(value)) throw new Error('Файл roadmap-launches.json должен содержать массив.')
  return value as Launch[]
}

function readRaw(file: string): { text: string; exists: boolean } {
  try {
    return { text: readFileSync(file, 'utf8'), exists: true }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { text: '', exists: false }
    throw error
  }
}

export const readLaunches = (file: string): Launch[] => parseLaunches(readRaw(file).text)

// Чтение, сравнение и запись идут под общей блокировкой; запись атомарна (временный файл и замена), конфликт — «повторите команду».
export function updateLaunches(file: string, change: (current: Launch[]) => Launch[], hooks?: Hooks): void {
  mkdirSync(dirname(file), { recursive: true })
  const release = acquireClaim(`${file}.lock`, () => new Error(`Файл ${file} изменяется другим процессом, повторите команду.`))
  try {
    const { text, exists } = readRaw(file)
    const next = `${JSON.stringify(change(parseLaunches(text)), null, 2)}\n`
    hooks?.beforeWrite?.()
    if (exists) {
      writeIfUnchanged(file, text, next)
      return
    }
    if (existsSync(file)) throw new Error(`Файл ${file} изменён другим процессом, повторите команду.`)
    writeFileAtomic(file, next)
  } finally {
    release()
  }
}

export const addLaunches = (file: string, entries: Launch[], hooks?: Hooks): void =>
  updateLaunches(file, current => {
    const taken = entries.find(entry => current.some(launch => launch.roadmap === entry.roadmap && launch.id === entry.id))
    if (taken) throw new Error(`Шаг ${taken.id} роадмапа «${taken.roadmap}» уже записан другим запуском, повторите команду.`)
    return [...current, ...entries]
  }, hooks)

export function removeLaunch(file: string, roadmap: string, id: string): boolean {
  const matches = (launch: Launch): boolean => launch.roadmap === roadmap && launch.id === id
  if (!readLaunches(file).some(matches)) return false
  updateLaunches(file, current => current.filter(launch => !matches(launch)))
  return true
}
