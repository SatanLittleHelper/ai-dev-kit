import { createHash, randomUUID } from 'node:crypto'
import { linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathsAlias, repoRelative } from './evidence.mts'
import type { Session } from './types.mts'

export const IMPLEMENTATION_LABEL = 'implementation'
const LABEL = /^[a-z][a-z0-9-]*$/
const MARKER = /^<!-- plan-review:([a-z][a-z0-9-]*) -->$/
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const LIST = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]{1,4}(?=\S)/
const GENERATED = '<!-- plan-review:generated -->'
const DISAGREEMENT_OPEN = '<!-- plan-review:disagreement -->'
const hashOf = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
const NOTICE = '> В копии для согласования показаны выбранные части полного плана.'
const FULL_NOTICE = '> Показан полный план: границы выбранных и исключённых областей отмечены строками «── область … ──». Согласуется весь план.'

export function sameReviewedContent(reviewed: string, candidate: string): boolean {
  return contentWithoutMarkers(reviewed) === contentWithoutMarkers(candidate)
}

function contentWithoutMarkers(markdown: string): string {
  return mapPlanMarkers(withoutDisagreement(markdown), () => '')
}

function withoutDisagreement(markdown: string): string {
  return markdown
    .replace(/^<!-- plan-review:disagreement -->\r?\n##[ \t]+Не сошлись[ \t]*\r?\n[\s\S]*?\n<!-- plan-review-disagreement:end -->\r?\n/, '')
    .replace(/^(<!-- plan-review:implementation -->\r?\n)##[ \t]+Не сошлись[ \t]*\r?\n[\s\S]*?\n<!-- plan-review-disagreement:end -->\r?\n/, '$1')
}

// Заменяет отдельные строки-маркеры implementation, tests и end вне кодовых блоков; остальные строки остаются байт в байт.
function mapPlanMarkers(markdown: string, replace: (marker: string) => string): string {
  let fence: { delimiter: string; indent: number } | undefined
  const listIndents = [0]
  const kept: string[] = []
  for (const raw of markdown.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const line = raw.replace(/\r?\n$/, '')
    const indent = line.match(/^ */)?.[0].length ?? 0
    if (fence && line.trim() && indent < fence.indent) fence = undefined
    while (!fence && line.trim() && listIndents.length > 1 && indent < listIndents.at(-1)!) listIndents.pop()
    const containerIndent = fence?.indent ?? listIndents.at(-1)!
    const insideList = line.slice(containerIndent)
    const list = fence ? null : LIST.exec(insideList)
    if (list) listIndents.push(containerIndent + list[0].length)
    const fenceLine = indent >= containerIndent ? FENCE.exec(list ? insideList.slice(list[0].length) : insideList) : null
    if (!fence && /^<!-- plan-review:(?:implementation|tests|end) -->$/.test(line)) {
      const text = replace(line)
      if (text) kept.push(text + (raw.endsWith('\r\n') ? '\r\n' : raw.endsWith('\n') ? '\n' : ''))
      continue
    }
    kept.push(raw)
    if (fenceLine) {
      const [, delimiter, tail] = fenceLine
      if (!fence) fence = { delimiter, indent: list ? containerIndent + list[0].length : containerIndent }
      else if (delimiter[0] === fence.delimiter[0] && delimiter.length >= fence.delimiter.length && !tail.trim()) fence = undefined
    }
  }
  return kept.join('')
}

// Полный план для человека: границы областей видны как обычный текст, а выбранная область (implementation) названа явно.
export function renderFullPlanReview(markdown: string): string {
  selectPlanBlocks(markdown, [IMPLEMENTATION_LABEL])
  return mapPlanMarkers(markdown, marker => {
    const label = /^<!-- plan-review:([a-z][a-z0-9-]*) -->$/.exec(marker)![1]
    if (label === 'end') return '> ── конец области ──\n'
    return `> ── область «${label}»: ${label === IMPLEMENTATION_LABEL ? 'выбрана для обычного показа' : 'исключена из обычного показа'} ──\n`
  })
}

export function reviewedPlanSnapshotPath(root: string, id: string, draftHash: string): string {
  return join(root, 'tmp', 'flow', id, `reviewed-plan-${draftHash}.md`)
}

// Читает снимок проверенного плана и возвращает его, только если SHA-256 совпадает с хешем ревью.
export function readReviewedPlanSnapshot(root: string, id: string, draftHash: string): string | undefined {
  if (!/^[a-f0-9]{64}$/.test(draftHash)) return undefined
  const path = reviewedPlanSnapshotPath(root, id, draftHash)
  if (repoRelative(root, root, path) === null) return undefined
  try {
    const text = readFileSync(path, 'utf8')
    return hashOf(text) === draftHash ? text : undefined
  } catch { return undefined }
}

// Атомарно сохраняет снимок: существующий снимок с тем же содержимым не трогается, чужое содержимое — ошибка.
export function writeReviewedPlanSnapshot(snapshot: string, text: string): boolean {
  mkdirSync(dirname(snapshot), { recursive: true })
  const temporary = `${snapshot}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, text, { flag: 'wx' })
    linkSync(temporary, snapshot)
    return true
  } catch (error) {
    try { return (error as NodeJS.ErrnoException).code === 'EEXIST' && readFileSync(snapshot, 'utf8') === text } catch { return false }
  } finally {
    rmSync(temporary, { force: true })
  }
}

function requestedLabels(labels: readonly string[]): Set<string> {
  if (labels.length === 0 || labels.some(label => !LABEL.test(label) || label === 'end')) {
    throw new Error('Укажите имена меток в формате implementation или tests.')
  }
  return new Set(labels)
}

export function selectPlanBlocks(markdown: string, labels: readonly string[]): { markdown: string; shortened: boolean } {
  const requested = requestedLabels(labels)
  const found = new Set<string>()
  const blocks: string[][] = []
  let block: { label: string; line: number; contents: string[] } | undefined
  let fence: { delimiter: string; indent: number } | undefined
  const listIndents = [0]
  let outsideLine: number | undefined
  let shortened = false

  const lines = markdown.match(/[^\n]*\n|[^\n]+$/g) ?? []
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/\r?\n$/, '')
    const lineNumber = index + 1
    const indent = line.match(/^ */)?.[0].length ?? 0
    if (fence && line.trim() && indent < fence.indent) fence = undefined
    while (!fence && line.trim() && listIndents.length > 1 && indent < listIndents.at(-1)!) listIndents.pop()
    const containerIndent = fence?.indent ?? listIndents.at(-1)!
    const insideList = line.slice(containerIndent)
    const list = fence ? null : LIST.exec(insideList)
    if (list) listIndents.push(containerIndent + list[0].length)
    const fenceLine = indent >= containerIndent ? FENCE.exec(list ? insideList.slice(list[0].length) : insideList) : null
    // Раздел «Не сошлись» неразмеченного плана закрывается своей строкой plan-review-disagreement:end, а не plan-review:end: это обычный текст, а не блок.
    const marker = fence === undefined && line.trimStart().startsWith('<!-- plan-review:') && line.trim() !== DISAGREEMENT_OPEN
    if (marker) {
      const match = MARKER.exec(line)
      if (!match) throw new Error(`Строка ${lineNumber}: неверный маркер плана.`)
      const [, label] = match
      if (label === 'end') {
        if (!block) throw new Error(`Строка ${lineNumber}: закрытие без открытого блока.`)
        if (requested.has(block.label)) blocks.push(block.contents)
        else shortened = true
        block = undefined
      } else {
        if (block) throw new Error(`Строка ${lineNumber}: вложенный блок плана.`)
        block = { label, line: lineNumber, contents: [] }
        found.add(label)
      }
      continue
    }

    if (block) block.contents.push(raw)
    else if (line.trim()) outsideLine ??= lineNumber

    if (fenceLine) {
      const [, delimiter, tail] = fenceLine
      if (fence === undefined) fence = { delimiter, indent: list ? containerIndent + list[0].length : containerIndent }
      else if (delimiter[0] === fence.delimiter[0] && delimiter.length >= fence.delimiter.length && !tail.trim()) fence = undefined
    }
  }

  if (block) throw new Error(`Строка ${block.line}: блок «${block.label}» не закрыт.`)
  if (found.size === 0 && requested.size === 1 && requested.has(IMPLEMENTATION_LABEL)) return { markdown, shortened: false }
  if (found.size > 0 && outsideLine !== undefined) throw new Error(`Строка ${outsideLine}: текст вне размеченного блока.`)
  const missing = [...requested].filter(label => !found.has(label))
  if (missing.length) throw new Error(`В плане отсутствуют метки: ${missing.join(', ')}.`)

  const separator = markdown.includes('\r\n') ? '\r\n' : '\n'
  return { markdown: blocks.map(lines => lines.join('')).join(separator), shortened }
}

export function planReviewPath(draft: string, labels: readonly string[] = [IMPLEMENTATION_LABEL]): string {
  const key = [...requestedLabels(labels)].sort().join(',')
  const suffix = key === IMPLEMENTATION_LABEL ? '' : `-${hashOf(key)}`
  return `${resolve(draft)}.review${suffix}.md`
}

export function writePlanReview(draft: string, labels: readonly string[], options: { full?: boolean } = {}): { path: string; draftHash: string; reviewHash: string } {
  const full = readFileSync(draft)
  const selected = options.full
    ? { markdown: renderFullPlanReview(full.toString('utf8')), shortened: false }
    : selectPlanBlocks(full.toString('utf8'), labels)
  const path = planReviewPath(draft, labels)
  if (pathsAlias(resolve(draft), path)) throw new Error('Путь копии совпадает с исходным черновиком.')
  if (lstatSync(path, { throwIfNoEntry: false })) {
    throw new Error(`Путь копии занят: ${path}. Завершите предыдущий показ или переместите посторонний файл.`)
  }

  const temporary = `${path}.${randomUUID()}.tmp`
  const separator = selected.markdown.includes('\r\n') ? '\r\n' : '\n'
  const prefix = options.full ? [GENERATED, '', FULL_NOTICE, ''] : selected.shortened ? [GENERATED, '', NOTICE, ''] : [GENERATED]
  const content = [...prefix, selected.markdown].join(separator)
  try {
    writeFileSync(temporary, content, { flag: 'wx' })
    linkSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }

  return { path, draftHash: hashOf(full), reviewHash: hashOf(content) }
}

export function releasePlanReview(path: string, expectedHash: string, preserveChanged = false): void {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return
  const bytes = readFileSync(path)
  if (bytes.toString('utf8', 0, GENERATED.length) !== GENERATED) return
  if (hashOf(bytes) === expectedHash) {
    rmSync(path, { force: true })
  } else if (preserveChanged) {
    // Сохраняем изменённые байты, освобождая стабильный путь следующего показа.
    renameSync(path, `${path}.changed-${randomUUID()}`)
  }
}

export function releaseSessionView(root: string, session: Session | undefined): void {
  const view = session?.reviewView
  if (session?.stage === 'plan' && view && view.path === planReviewPath(session.draft) &&
    repoRelative(root, root, view.path) !== null && !pathsAlias(resolve(root, session.target), view.path)) {
    releasePlanReview(view.path, view.hash, true)
  }
}

export function savePlanDraft(draft: string, target: string, expectedHash: string, expectedReviewHash: string, previousTargetHash?: string): void {
  if (pathsAlias(resolve(draft), resolve(target)) || pathsAlias(planReviewPath(draft), resolve(target))) {
    throw new Error('Целевой файл должен отличаться от черновика и его копии.')
  }
  const bytes = readFileSync(draft)
  if (hashOf(bytes) !== expectedHash) throw new Error('Черновик изменён после показа. Повторите согласование.')

  const view = planReviewPath(draft)
  const shown = lstatSync(view, { throwIfNoEntry: false })
  if (!shown?.isFile() || hashOf(readFileSync(view)) !== expectedReviewHash) {
    throw new Error('Копия изменилась после показа. Повторите согласование.')
  }

  const existing = lstatSync(target, { throwIfNoEntry: false })
  const targetBytes = existing?.isFile() ? readFileSync(target) : undefined
  if (targetBytes?.equals(bytes)) return
  const owned = targetBytes !== undefined && hashOf(targetBytes) === previousTargetHash
  if (existing && !owned) throw new Error(`Целевой путь занят другим файлом: ${target}.`)

  mkdirSync(dirname(target), { recursive: true })
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, bytes, { flag: 'wx' })
    if (owned) {
      if (!lstatSync(target, { throwIfNoEntry: false })?.isFile() || hashOf(readFileSync(target)) !== previousTargetHash) {
        throw new Error(`Целевой файл изменён: ${target}.`)
      }
      renameSync(temporary, target)
    } else {
      linkSync(temporary, target)
    }
  } finally {
    rmSync(temporary, { force: true })
  }
}

if (import.meta.main) {
  const [command, draft, ...args] = process.argv.slice(2)
  try {
    if (command === 'prepare' && draft) {
      process.stdout.write(JSON.stringify(writePlanReview(draft, args)) + '\n')
    } else if (command === 'save' && draft && (args.length === 3 || args.length === 4)) {
      savePlanDraft(draft, args[0], args[1], args[2], args[3])
    } else if (command === 'release' && draft && args.length > 0) {
      const [expectedHash, ...labels] = args
      releasePlanReview(planReviewPath(draft, labels.length ? labels : undefined), expectedHash)
    } else {
      throw new Error('Команды: prepare <черновик> <метки…>, release <черновик> <SHA-256 копии> [метки…], save <черновик> <цель> <SHA-256 черновика> <SHA-256 копии> [SHA-256 старой цели].')
    }
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`)
    process.exitCode = 1
  }
}
