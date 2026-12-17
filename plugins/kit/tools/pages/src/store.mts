import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { acquireClaim } from '../../shared/process-lock.mts'
import { CliError, cut } from './errors.mts'
import { fit } from './outline.mts'

const LIST_MAX = 50

export interface Io {
  writeFileSync(path: string, data: string): void
  renameSync(from: string, to: string): void
}

export const realIo: Io = {
  writeFileSync: (path, data) => writeFileSync(path, data),
  renameSync: (from, to) => renameSync(from, to),
}

export type Git = (cwd: string, args: string[]) => { status: number; stdout: string }

export const realGit: Git = (cwd, args) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  return { status: result.status ?? 128, stdout: result.stdout ?? '' }
}

export const pagesDir = (root: string): string => join(root, 'tmp', 'pages')

const safeId = (id: string): string => {
  if (!/^[\w.-]+$/.test(id) || id === '.' || id === '..') throw new CliError(`Недопустимый идентификатор страницы «${cut(id)}»`, 'usage', 2)
  return id
}

const unprotected = (reason: string): CliError =>
  new CliError(`Страницы нельзя сохранять: ${reason}. Закрытые страницы не должны попасть в коммит.`, 'unprotected', 2)

// Проверяются настоящие пути обоих файлов будущей ревизии (paths), а не условный каталог.
export const revisionPaths = (id: string, revision: string): string[] => ['page.md', 'meta.json'].map(name => `tmp/pages/${id}/${revision}/${name}`)

export function protect(root: string, options: { autoExclude: boolean; paths: string[]; git?: Git; append?: (path: string, data: string) => void }): void {
  const git = options.git ?? realGit
  if (git(root, ['rev-parse', '--git-dir']).status !== 0) return
  const ignored = (): boolean => options.paths.every(path => git(root, ['check-ignore', '-q', path]).status === 0)
  if (git(root, ['ls-files', 'tmp/pages']).stdout.trim()) throw unprotected('файлы в tmp/pages уже отслеживаются Git')
  if (ignored()) return
  if (!options.autoExclude) throw unprotected('tmp/pages не игнорируется Git, а pages.autoExclude выключен: добавьте /tmp/pages/ в .gitignore')
  try {
    const file = resolve(root, git(root, ['rev-parse', '--git-path', 'info/exclude']).stdout.trim())
    const prefix = git(root, ['rev-parse', '--show-prefix']).stdout.trim()
    mkdirSync(dirname(file), { recursive: true })
    ;(options.append ?? appendFileSync)(file, `\n/${prefix}tmp/pages/\n`)
  } catch (error) {
    throw unprotected(`не удалось записать .git/info/exclude (${String(error)})`)
  }
  if (!ignored()) throw unprotected('исключение записано, но Git его не применяет')
}

export const newRevision = (): string => `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`

export function save(root: string, id: string, page: { markdown: string; meta: object }, io: Io = realIo, revision: string = newRevision()): string {
  const pageDir = join(pagesDir(root), safeId(id))
  mkdirSync(pageDir, { recursive: true })
  const release = acquireClaim(join(pagesDir(root), `${id}.lock`), pid => new CliError(`Страница ${id} сейчас загружается процессом ${pid}`, 'busy'))
  const revisionDir = join(pageDir, revision)
  try {
    try {
      mkdirSync(revisionDir)
      io.writeFileSync(join(revisionDir, 'page.md'), page.markdown)
      io.writeFileSync(join(revisionDir, 'meta.json'), JSON.stringify(page.meta, null, 2))
      io.writeFileSync(join(pageDir, 'current.tmp'), revision)
      io.renameSync(join(pageDir, 'current.tmp'), join(pageDir, 'current'))
    } catch (error) {
      rmSync(revisionDir, { recursive: true, force: true })
      rmSync(join(pageDir, 'current.tmp'), { force: true })
      throw error
    }
    // Ревизия уже опубликована: ошибка уборки не должна ни откатывать её, ни ломать загрузку.
    try {
      for (const name of readdirSync(pageDir)) {
        if (name !== 'current' && name !== revision) rmSync(join(pageDir, name), { recursive: true, force: true })
      }
    } catch {
      // лишние ревизии уберёт следующая загрузка
    }
  } finally {
    release()
  }
  return revision
}

export function readCurrent(root: string, id: string): { markdown: string; meta: Record<string, unknown>; revision: string } {
  const dir = join(pagesDir(root), safeId(id))
  // Ошибка чтения ревизии повторяется, только пока указатель current сдвигается: каждая неудача означает новую публикацию,
  // поэтому цикл конечен и читатель получает целую пару либо ошибку испорченной ревизии.
  let previous: string | undefined
  for (;;) {
    let revision: string
    try {
      revision = readFileSync(join(dir, 'current'), 'utf8').trim()
    } catch {
      break
    }
    if (revision === previous) break
    previous = revision
    try {
      return {
        revision,
        markdown: readFileSync(join(dir, revision, 'page.md'), 'utf8'),
        meta: JSON.parse(readFileSync(join(dir, revision, 'meta.json'), 'utf8')) as Record<string, unknown>,
      }
    } catch {
      // ревизию успели заменить новой: читаем указатель ещё раз
    }
  }
  throw new CliError(`Нет сохранённой страницы «${cut(id)}»: посмотрите список командой pages list`, 'not-found')
}

const pageIds = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort() : []

export function listPages(root: string): { result: 'ok'; total: number } & Record<string, unknown> {
  const ids = pageIds(pagesDir(root))
  const items = ids.flatMap(id => {
    try {
      const { meta } = readCurrent(root, id)
      return [{ id, title: cut(String(meta.title ?? '')), source: cut(String(meta.source ?? '')), fetchedAt: meta.fetchedAt }]
    } catch {
      return []
    }
  })
  return fit({ result: 'ok' as const, total: items.length }, 'pages', items, LIST_MAX) as { result: 'ok'; total: number } & Record<string, unknown>
}

export function clean(root: string, id?: string): string[] {
  const dir = pagesDir(root)
  const ids = id === undefined ? pageIds(dir) : [safeId(id)]
  return ids.filter(name => {
    if (!existsSync(join(dir, name))) return false
    rmSync(join(dir, name), { recursive: true, force: true })
    return true
  })
}
