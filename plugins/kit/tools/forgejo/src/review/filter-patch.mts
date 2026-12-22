import { classify } from './classify.mts'
import type { Category, Rules } from './classify.mts'

export interface FileBlock {
  path: string
  oldPath: string | null
  text: string
}

export interface HiddenFile {
  path: string
  category: Category
}

export interface Filtered {
  patch: string
  hidden: HiddenFile[]
  kept: string[]
  hiddenAll: boolean
}

export interface DiffLine {
  old: number | null
  new: number | null
  kind: ' ' | '+' | '-'
  text: string
}

// Путь файла в новой версии: для переименования — `rename to`, иначе `b/<путь>` из заголовка.
function pathOf(text: string): string {
  const renamed = /^rename to (.+)$/m.exec(text)
  if (renamed) return renamed[1]
  return /^diff --git a\/(.+?) b\/(.+)$/m.exec(text)?.[2] ?? ''
}

export function splitPatch(patch: string): FileBlock[] {
  return patch.split(/^(?=diff --git )/m).filter(piece => piece.startsWith('diff --git ')).map(text => ({ path: pathOf(text), oldPath: /^rename from (.+)$/m.exec(text)?.[1] ?? /^diff --git a\/([^\s]+) b\/([^\s]+)$/m.exec(text)?.[1] ?? null, text }))
}

// Целые блоки скрытых файлов вырезаются, остальной текст остаётся побайтно прежним.
export function filterPatch(patch: string, rules: Rules, show: readonly Category[] = []): Filtered {
  const blocks = splitPatch(patch)
  const hidden: HiddenFile[] = []
  const kept: FileBlock[] = []
  for (const block of blocks) {
    const category = classify(block.path, rules)
    if (category && !show.includes(category)) hidden.push({ path: block.path, category })
    else kept.push(block)
  }
  return { patch: kept.map(block => block.text).join(''), hidden, kept: kept.map(block => block.path), hiddenAll: blocks.length > 0 && kept.length === 0 }
}

// Строки хунков блока с номерами в старой и новой версии файла.
export function numberedLines(blockText: string): DiffLine[] {
  const lines: DiffLine[] = []
  let oldNumber = 0
  let newNumber = 0
  let inHunk = false
  for (const line of blockText.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (header) {
      oldNumber = Number(header[1])
      newNumber = Number(header[2])
      inHunk = true
      continue
    }
    if (!inHunk) continue
    const kind = line[0]
    if (kind === ' ') lines.push({ old: oldNumber++, new: newNumber++, kind, text: line.slice(1) })
    else if (kind === '+') lines.push({ old: null, new: newNumber++, kind, text: line.slice(1) })
    else if (kind === '-') lines.push({ old: oldNumber++, new: null, kind, text: line.slice(1) })
  }
  return lines
}

function blockOf(patch: string, path: string): FileBlock | undefined {
  return splitPatch(patch).find(block => block.path === path)
}

// Входит ли строка новой версии файла в какой-нибудь хунк патча.
export function touches(patch: string, path: string, line: number): boolean {
  const block = blockOf(patch, path)
  return block !== undefined && numberedLines(block.text).some(item => item.new === line)
}

// Код размеченного диапазона и `margin` строк вокруг; строки вида «<номер>: <текст>».
export function codeAround(patch: string, path: string, side: 'new' | 'old', start: number, end: number, margin = 3): string {
  const block = blockOf(patch, path)
  if (!block) return ''
  return numberedLines(block.text)
    .map(item => ({ n: side === 'new' ? item.new : item.old, text: item.text }))
    .filter((item): item is { n: number; text: string } => item.n !== null && item.n >= start - margin && item.n <= end + margin)
    .map(item => `${item.n}: ${item.text}`)
    .join('\n')
}

export function selectReviewFiles(patch: string, paths: ReadonlySet<string>): { patch: string; hidden: string[] } {
  const blocks = splitPatch(patch)
  const keep = (b: FileBlock) => b.oldPath === null || paths.has(b.path) || paths.has(b.oldPath)
  return { patch: blocks.filter(keep).map(b => b.text).join(''), hidden: blocks.filter(b => !keep(b)).map(b => b.path) }
}
