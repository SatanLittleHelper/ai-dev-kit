import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, posix } from 'node:path'

export interface ChangedFile { path: string; status: string }

export interface Scope {
  root: string
  base: string
  baseDetermined: boolean
  reason?: string
  files: ChangedFile[]
  empty: boolean
  emptySummary?: string
  conventions: string[]
}

export class ScopeError extends Error {}

const CONVENTION_FILES = ['AGENTS.md', 'CLAUDE.md']
const UNKNOWN_BASE = 'база не определена, коммиты задачи не проверены'

const tryGit = (cwd: string, args: string[]): string | null => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return result.status === 0 ? result.stdout : null
}

const git = (cwd: string, args: string[]): string => {
  const output = tryGit(cwd, args)
  if (output === null) throw new ScopeError(`git ${args.join(' ')} завершился ошибкой.`)
  return output
}

const mergeBase = (root: string, ref: string): string | null => tryGit(root, ['merge-base', 'HEAD', ref])?.trim() ?? null

function resolveBase(root: string, explicit?: string): { base: string; baseDetermined: boolean } {
  if (explicit !== undefined) {
    const base = mergeBase(root, explicit)
    if (!base) throw new ScopeError(`Не удалось найти общую базу с ревизией ${explicit}.`)
    return { base, baseDetermined: true }
  }
  const remote = tryGit(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])?.trim()
  for (const ref of [remote, 'refs/heads/main', 'refs/heads/master']) {
    const base = ref ? mergeBase(root, ref) : null
    if (base) return { base, baseDetermined: true }
  }
  return { base: git(root, ['rev-parse', 'HEAD']).trim(), baseDetermined: false }
}

function changedFiles(root: string, base: string): ChangedFile[] {
  const fields = git(root, ['diff', '--name-status', '--no-renames', '-z', base]).split('\0').filter(Boolean)
  const files = new Map<string, string>()
  for (let index = 0; index < fields.length; index += 2) files.set(fields[index + 1], fields[index])
  for (const path of git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)) files.set(path, '?')
  return [...files].map(([path, status]) => ({ path, status })).sort((a, b) => (a.path < b.path ? -1 : 1))
}

function conventionsFor(root: string, files: ChangedFile[]): string[] {
  const dirs = new Set<string>()
  for (const { path } of files) {
    for (let dir = posix.dirname(path); !dirs.has(dir); dir = posix.dirname(dir)) dirs.add(dir)
  }
  return [...dirs]
    .flatMap(dir => CONVENTION_FILES.map(name => posix.join(dir, name)))
    .filter(path => existsSync(join(root, path)))
    .sort()
}

export function computeScope(cwd: string, explicitBase?: string): Scope {
  const top = tryGit(cwd, ['rev-parse', '--show-toplevel'])?.trim()
  if (!top) throw new ScopeError('Команда выполняется внутри git-репозитория.')
  const { base, baseDetermined } = resolveBase(top, explicitBase)
  const files = changedFiles(top, base)
  const empty = files.length === 0
  return {
    root: top,
    base,
    baseDetermined,
    ...(baseDetermined ? {} : { reason: `В составе только незакоммиченное: ${UNKNOWN_BASE}.` }),
    files,
    empty,
    ...(empty ? { emptySummary: baseDetermined ? 'Изменений нет' : `Изменений в рабочем дереве нет; ${UNKNOWN_BASE}` } : {}),
    conventions: conventionsFor(top, files),
  }
}
