import { createHash, randomUUID } from 'node:crypto'
import { constants, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, relative, sep } from 'node:path'

// Путь строго внутри родителя (без самого родителя и без выхода через `..`).
export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel !== '' && !isAbsolute(rel) && rel.split(sep)[0] !== '..'
}

// Удаляет пустой каталог; отсутствующий или непустой не считается ошибкой.
export function removeEmpty(dir: string): void {
  try {
    rmdirSync(dir)
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
  }
}

export const sha256 = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')

export function verifyArchive(copy: string, expected?: string): { ok: boolean; reason?: string } {
  const info = lstatSync(copy, { throwIfNoEntry: false })
  const sidecar = lstatSync(`${copy}.sha256`, { throwIfNoEntry: false })
  if (info && (!info.isFile() || (sidecar && !sidecar.isFile()))) return { ok: false, reason: `архивная копия ${basename(copy)} не является обычным файлом` } // символические ссылки не принимаются
  if (!info || info.size === 0) return { ok: false, reason: `архивная копия ${basename(copy)} отсутствует или пуста` }
  const recorded = existsSync(`${copy}.sha256`) ? readFileSync(`${copy}.sha256`, 'utf8').trim() : undefined
  const actual = sha256(copy)
  if (recorded !== actual) return { ok: false, reason: `хеш копии ${basename(copy)} не совпадает с записанным рядом` }
  if (expected !== undefined && expected !== actual) return { ok: false, reason: `хеш копии ${basename(copy)} не совпадает с ожидаемым (зарегистрированным во flow)` }
  return { ok: true }
}

// Каталог архива и все его существующие родители должны лежать внутри рабочего дерева (символическая ссылка наружу — отказ).
export function assertInside(root: string, dir: string): void {
  const base = realpathSync(root)
  if (relative(root, dir).split(sep)[0] === '..') throw new Error(`Каталог ${dir} выходит за пределы репозитория.`)
  // Идём от корня вниз по компонентам: отсутствующий компонент — конец проверки, ссылка разыменовывается, битая ссылка и не-каталог — отказ.
  let current = base
  for (const part of relative(root, dir).split(sep).filter(Boolean)) {
    current = join(current, part)
    const info = lstatSync(current, { throwIfNoEntry: false })
    if (!info) return
    if (info.isSymbolicLink()) {
      let real: string
      try { real = realpathSync(current) } catch { throw new Error(`Компонент ${current} пути — битая ссылка.`) }
      if (real !== base && !real.startsWith(`${base}${sep}`)) throw new Error(`Каталог архива ${dir} выходит за пределы репозитория.`)
      current = real
    }
    if (!statSync(current).isDirectory()) throw new Error(`Компонент ${current} пути архива не является каталогом.`)
  }
}

// Состояние назначения для предпроверки (общей для реального запуска и --dry-run): valid, free, resume (одиночный sha с верным хешем) или conflict.
export function classifyArchive(root: string, destDir: string, name: string, expected: string): { state: 'valid' | 'free' | 'resume' | 'conflict'; reason?: string } {
  assertInside(root, destDir)
  const copy = join(destDir, name)
  const copyInfo = lstatSync(copy, { throwIfNoEntry: false })
  const shaInfo = lstatSync(`${copy}.sha256`, { throwIfNoEntry: false })
  if (!copyInfo && !shaInfo) return { state: 'free' }
  if (!copyInfo && shaInfo?.isFile() && readFileSync(`${copy}.sha256`, 'utf8').trim() === expected) return { state: 'resume' }
  const check = copyInfo ? verifyArchive(copy, expected) : { ok: false, reason: `файл ${name}.sha256 конфликтует с ожидаемым хешем` }
  return check.ok ? { state: 'valid' } : { state: 'conflict', reason: check.reason }
}

// Публикация без перезаписи: временные файлы → linkSync (EEXIST при любой гонке). Пара: сначала `.sha256`, затем копия.
// Продолжение прерванной публикации: одиночный `.sha256` с ожидаемым хешем сохраняется как есть, публикуется только копия.
// Весь вызов — под одним блоком очистки: сначала временные файлы и созданные компоненты пары, затем (если каталог создан этим вызовом) сам каталог.
export function archiveCopy(root: string, source: string, destDir: string, expected: string, hooks: { failShaWrite?: boolean; failCopy?: boolean; failBetweenRenames?: boolean; mutateSource?: () => void } = {}): string[] {
  const target = join(destDir, basename(source))
  const shaFile = `${target}.sha256`
  const nonce = randomUUID()
  const tempCopy = `${target}.${nonce}.tmp`
  const tempSha = `${shaFile}.${nonce}.tmp`
  const created: string[] = []
  const hash = sha256(source)
  if (hash !== expected) throw new Error(`Хеш исходника ${basename(source)} не равен ожидаемому.`)
  const plan = classifyArchive(root, destDir, basename(source), expected)
  if (plan.state === 'conflict') throw new Error(`Архив ${basename(target)} уже существует и не прошёл проверку: файлы не перезаписываются. ${plan.reason ?? ''}`.trim())
  if (plan.state === 'valid') return created
  const createdDir = !existsSync(destDir)
  try {
    mkdirSync(destDir, { recursive: true })
    assertInside(root, destDir)
    if (hooks.failCopy) throw new Error('имитация сбоя копирования')
    hooks.mutateSource?.()
    copyFileSync(source, tempCopy, constants.COPYFILE_EXCL)
    if (statSync(tempCopy).size === 0) throw new Error(`Копия ${basename(source)} пуста: пустые документы не архивируются.`)
    if (sha256(tempCopy) !== expected) throw new Error(`Исходник ${basename(source)} изменился во время копирования.`)
    if (plan.state === 'free') {
      writeFileSync(tempSha, `${expected}\n`, { flag: 'wx' })
      if (hooks.failShaWrite) throw new Error('имитация сбоя записи sha256')
      linkSync(tempSha, shaFile)
      created.push(shaFile)
    }
    if (hooks.failBetweenRenames) throw new Error('имитация сбоя между публикациями пары')
    linkSync(tempCopy, target)
    created.push(target)
    return created
  } catch (error) {
    for (const file of [tempCopy, tempSha, ...created]) rmSync(file, { force: true })
    if (createdDir) removeEmpty(destDir)
    throw error
  } finally {
    rmSync(tempCopy, { force: true })
    rmSync(tempSha, { force: true })
  }
}
