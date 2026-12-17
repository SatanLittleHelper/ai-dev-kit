import { CliError, cut } from './errors.mts'
import { headings, type Heading } from './outline.mts'

export const READ_DEFAULT = 20 * 1024
export const READ_MAX = 40 * 1024
const READ_MIN = 16
const CHOICES = 10

export interface ReadOptions {
  section?: string
  sectionIndex?: number
  lines?: string
  from?: string
  to?: number
  maxBytes?: number
}

export interface ReadMeta {
  id: string
  title: string
  version?: unknown
  revision?: string
}

export type ReadResult =
  | { result: 'ok'; id: string; title: string; version?: number; revision?: string; text: string; truncated: boolean; range: { from: number; to: number }; next?: { line: number; offset: number; to: number } }
  | { result: 'needs-input'; question: string; options: { index: number; line: number; level: number; path: string }[] }

const usage = (message: string): CliError => new CliError(message, 'usage', 2)

// Предел относится к размеру тела в ответе JSON: кавычки, обратные косые и переводы строк занимают после экранирования больше байт.
const weight = (text: string): number => Buffer.byteLength(JSON.stringify(text)) - 2

const segments = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

function pathOf(list: Heading[], target: Heading): string {
  const chain: Heading[] = []
  for (const heading of list) {
    if (heading.line > target.line) break
    while (chain.length && chain[chain.length - 1].level >= heading.level) chain.pop()
    chain.push(heading)
  }
  return cut(chain.map(item => item.title).join(' › '))
}

export function read(markdown: string, options: ReadOptions, meta: ReadMeta): ReadResult {
  const max = options.maxBytes ?? READ_DEFAULT
  if (!Number.isInteger(max) || max < READ_MIN || max > READ_MAX) throw usage(`--max-bytes: целое от ${READ_MIN} до ${READ_MAX}`)
  const segs = segments(markdown)
  let start = 0
  let end = segs.length - 1
  let offset = 0

  if (options.section !== undefined) {
    const list = headings(markdown)
    const wanted = options.section.trim().toLowerCase()
    const matches = list.filter(item => item.title.toLowerCase() === wanted)
    if (matches.length === 0) throw new CliError(`Нет раздела «${cut(options.section)}»: посмотрите оглавление командой pages outline`, 'not-found')
    if (matches.length > 1 && options.sectionIndex === undefined) {
      return {
        result: 'needs-input',
        question: `Заголовок «${cut(options.section)}» встречается ${matches.length} раз: повторите вызов с --section-index <номер>`,
        options: matches.slice(0, CHOICES).map((item, index) => ({ index: index + 1, line: item.line, level: item.level, path: pathOf(list, item) })),
      }
    }
    const picked = matches[(options.sectionIndex ?? 1) - 1]
    if (!picked) throw usage(`--section-index: от 1 до ${matches.length}`)
    const next = list.find(item => item.line > picked.line && item.level <= picked.level)
    start = picked.line - 1
    end = next ? next.line - 2 : segs.length - 1
  }

  if (options.lines !== undefined) {
    const match = /^(\d+)-(\d+)$/.exec(options.lines)
    const from = Number(match?.[1])
    const to = Number(match?.[2])
    if (!match || from < 1 || from > to || to > segs.length) throw usage(`--lines: нужен диапазон от-до внутри файла из ${segs.length} строк`)
    start = from - 1
    end = to - 1
  }

  if (options.from !== undefined) {
    const match = /^(\d+):(\d+)$/.exec(options.from)
    const line = Number(match?.[1])
    if (!match || line < 1 || line > segs.length || Number(match[2]) >= segs[line - 1].length) throw usage(`--from: нужна позиция строка:смещение внутри файла из ${segs.length} строк`)
    start = line - 1
    offset = Number(match[2])
  }

  if (options.to !== undefined) end = Math.min(end, options.to - 1)

  let text = ''
  let used = 0
  let next: { line: number; offset: number; to: number } | undefined
  for (let index = start; index <= end; index += 1) {
    const from = index === start ? offset : 0
    const piece = segs[index].slice(from)
    const size = weight(piece)
    if (used + size <= max) {
      text += piece
      used += size
      continue
    }
    if (used > 0) {
      next = { line: index + 1, offset: from, to: end + 1 }
    } else {
      let taken = 0
      for (const char of piece) {
        if (used + weight(char) > max) break
        text += char
        used += weight(char)
        taken += char.length
      }
      next = { line: index + 1, offset: from + taken, to: end + 1 }
    }
    break
  }

  return {
    result: 'ok',
    id: meta.id,
    title: cut(meta.title),
    ...(typeof meta.version === 'number' ? { version: meta.version } : {}),
    ...(meta.revision ? { revision: meta.revision } : {}),
    text,
    truncated: next !== undefined,
    range: { from: start + 1, to: end + 1 },
    ...(next ? { next } : {}),
  }
}
