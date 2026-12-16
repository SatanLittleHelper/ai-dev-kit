// Общие примитивы сайдкара-раннера: CLI-парсинг, пути, slug, состояние, lock, gitignore.
// Тексты сообщений об ошибках — дословный контракт для пользователей, не править формулировки.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'

export class SidecarError extends Error {
  exitCode: number
  hint?: string
  capturedSessionId?: string | null
  stdoutPath?: string

  constructor(message: string, opts: { exitCode?: number; hint?: string } = {}) {
    super(message)
    this.exitCode = opts.exitCode ?? 1
    this.hint = opts.hint
  }
}

export const fail = (message: string, opts?: { exitCode?: number; hint?: string }): never => {
  throw new SidecarError(message, opts)
}

// Собирает error-конверт для диспетчера cli/main.mts из произвольного thrown-значения.
// Не-SidecarError (в т.ч. `throw 'строка'` или обычный Error) оборачивается в SidecarError БЕЗ
// hint: поле `error` в stdout-конверте есть всегда, а `hint` — только у настоящего SidecarError
// с hint. Возвращает готовые stdout/stderr-строки и exitCode, ничего не печатая сам.
export function errorEnvelope(err: unknown): { body: string; stderr: string[]; exitCode: number } {
  const e = err instanceof SidecarError ? err : new SidecarError(String((err as { message?: unknown })?.message ?? err))
  const body = JSON.stringify({ ok: false, error: e.message, ...(e.hint ? { hint: e.hint } : {}) }) + '\n'
  const stderr: string[] = [`sidecar: ${e.message}\n`]
  if (e.hint) stderr.push(`hint: ${e.hint}\n`)
  if (process.env.SIDECAR_DEBUG) stderr.push(`${e.stack}\n`)
  return { body, stderr, exitCode: e.exitCode ?? 1 }
}

// Целочисленный лимит-флаг (`--max`, `--max-checkpoints`): positive integer и hard cap.
// Формат сообщений общий для обеих петель, cap передаёт вызывающий (значения у петель разные).
export function requireIntFlag(raw: string | boolean | undefined, flag: string, cap: number): number | null {
  if (raw === undefined) return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 1) fail(`${flag} must be a positive integer; got ${raw}`)
  if (n > cap) fail(`${flag} exceeds hard cap of ${cap}`)
  return n
}

// `--timeout=<минут>` с приоритетом значения из профиля; default/cap у каждой петли свои
// (review 20/60, implement 45/120). Тексты ошибок — дословный контракт SKILL.
export function resolveTimeoutMs({ flags, profileTimeoutMin, defaultMin, hardMin }: {
  flags: Record<string, string | boolean>
  profileTimeoutMin: number | null
  defaultMin: number
  hardMin: number
}): number {
  const requested = flags.timeout !== undefined ? Number(flags.timeout)
    : profileTimeoutMin != null ? Number(profileTimeoutMin) : null
  if (requested !== null && (!Number.isFinite(requested) || requested < 1)) {
    fail(`timeout must be a positive integer (minutes); got ${flags.timeout ?? profileTimeoutMin}`)
  }
  if (requested !== null && requested > hardMin) fail(`timeout exceeds hard cap of ${hardMin} minutes`)
  return (requested ?? defaultMin) * 60 * 1000
}

export function parseArgs(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = []
  const flags: Record<string, string | boolean> = {}
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1)
      } else {
        const key = a.slice(2)
        const next = args[i + 1]
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next
          i++
        } else {
          flags[key] = true
        }
      }
    } else {
      positional.push(a)
    }
  }
  return { positional, flags }
}

export function fileSha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function slugify(p: string, fallback: string): string {
  const base = basename(p).replace(/\.md$/i, '')
  const clean = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || fallback
  return clean
}

export function resolveTarget(pathArg: string, { allowMissing = false, label }: { allowMissing?: boolean; label: 'doc' | 'plan' }): { abs: string; rel: string; cwd: string } {
  const cwd = process.cwd()
  const abs = isAbsolute(pathArg) ? pathArg : resolve(cwd, pathArg)
  if (!existsSync(abs) && !allowMissing) fail(`${label} not found: ${pathArg}`)
  if (existsSync(abs) && !statSync(abs).isFile()) fail(`${label} path is not a file: ${pathArg}`)
  const rel = relative(cwd, abs)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    fail(`${label} must live inside the working directory (${cwd}); got ${pathArg}`)
  }
  return { abs, rel, cwd }
}

export function stateDirFor(info: { abs: string; rel: string; cwd: string }, stateRoot: string, pathKey: 'doc_path' | 'plan_path'): { slug: string; dir: string; root: string } {
  const root = join(info.cwd, stateRoot)
  const baseSlug = slugify(info.rel, pathKey === 'doc_path' ? 'doc' : 'plan')
  let slug = baseSlug
  // Коллизия: если <root>/<slug>/state.json существует и ссылается на другой путь, дополняем слаг хэшем rel.
  const candidate = join(root, slug)
  const candidateState = join(candidate, 'state.json')
  if (existsSync(candidateState)) {
    try {
      const existing = JSON.parse(readFileSync(candidateState, 'utf8'))
      if (existing[pathKey] && existing[pathKey] !== info.rel) {
        const hash = createHash('sha1').update(info.rel).digest('hex').slice(0, 6)
        slug = `${baseSlug}-${hash}`
      }
    } catch {
      // malformed state — treat as fresh using baseSlug
    }
  }
  return { slug, dir: join(root, slug), root }
}

export function loadState(target: string | { dir: string }): any | null {
  const dir = typeof target === 'string' ? target : target.dir
  const p = join(dir, 'state.json')
  if (!existsSync(p)) return null
  try {
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch (err) {
    fail(`state.json is malformed at ${p}: ${(err as Error).message}`)
  }
}

export function saveState(dirObj: { dir: string }, state: unknown): void {
  if (!existsSync(dirObj.dir)) mkdirSync(dirObj.dir, { recursive: true })
  writeFileSync(join(dirObj.dir, 'state.json'), `${JSON.stringify(state, null, 2)}\n`)
}

export function acquireLock(dirObj: { dir: string }): () => void {
  const lockPath = join(dirObj.dir, '.lock')
  if (!existsSync(dirObj.dir)) mkdirSync(dirObj.dir, { recursive: true })
  if (existsSync(lockPath)) {
    const pid = Number(readFileSync(lockPath, 'utf8').trim())
    if (pid && pidIsAlive(pid)) {
      throw new SidecarError(`state dir locked by pid ${pid}: ${dirObj.dir}`, { exitCode: 2 })
    }
    if (pid) unlinkSync(lockPath)
  }
  try {
    writeFileSync(lockPath, String(process.pid), { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    throw new SidecarError(`state dir locked: ${dirObj.dir}`, { exitCode: 2 })
  }
  return () => {
    try { unlinkSync(lockPath) } catch {}
  }
}

export function pidIsAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

// Мягкое чтение JSON: нет файла или битый JSON — null.
export function readJsonOrNull(path: string): any | null {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null }
}

// Атомарная запись JSON: временный файл рядом (с PID, чтобы параллельные писатели не затирали чужой) и rename.
export function writeJsonAtomic(path: string, value: unknown): void {
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(value))
  renameSync(temporary, path)
}

export function ensureGitignore(cwd: string, entry: string): void {
  const gi = join(cwd, '.gitignore')
  const bare = entry.replace(/\/+$/, '')
  if (!existsSync(gi)) {
    if (!inGitRepo(cwd)) return
    writeFileSync(gi, `${entry}\n`)
    return
  }
  const contents = readFileSync(gi, 'utf8')
  const hit = contents
    .split(/\r?\n/)
    .some((line) => line.trim() === entry || line.trim() === bare)
  if (!hit) {
    const sep = contents.endsWith('\n') || contents.length === 0 ? '' : '\n'
    writeFileSync(gi, `${contents}${sep}${entry}\n`)
  }
}

export function inGitRepo(cwd: string): boolean {
  const r = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd, encoding: 'utf8' })
  return r.status === 0 && r.stdout.trim() === 'true'
}

export function headSha(cwd: string): string | null {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' })
  if (r.status !== 0) return null
  return r.stdout.trim() || null
}
