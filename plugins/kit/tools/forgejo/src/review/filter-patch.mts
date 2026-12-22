import { classify } from './classify.mts'
import type { Category, Rules } from './classify.mts'

export interface FileBlock {
  path: string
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
  return patch.split(/^(?=diff --git )/m).filter(piece => piece.startsWith('diff --git ')).map(text => ({ path: pathOf(text), text }))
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

// Куда переехала строка по диффу `git diff -U0` одного файла. `changed` — саму строку заменили или удалили.
export function mapLine(diff: string, line: number): { line: number; changed: boolean } {
  let shift = 0
  for (const [, from, removed = '1', to, added = '1'] of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    // У чистой вставки `from` — строка, после которой добавлено.
    const first = Number(removed) === 0 ? Number(from) + 1 : Number(from)
    if (line < first) break
    if (line < first + Number(removed)) return { line: Math.max(Number(to), 1), changed: true }
    shift += Number(added) - Number(removed)
  }
  return { line: line + shift, changed: false }
}
