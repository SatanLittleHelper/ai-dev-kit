const MIN_LINES = 8
const MIN_CHARS = 400

const IGNORE = /^<!--\s*duplicate-check:ignore(?:\s+(.*?))?\s*-->$/
const END = /^<!--\s*duplicate-check:end\s*-->$/
const COMMENT = /^<!--.*-->$/

// text === null — разрыв на месте исключённого фрагмента: он не совпадает ни с чем.
export interface SourceLine { line: number; text: string | null }
export interface Range { from: number; to: number }
export interface Duplicate { current: Range; previous: Range }

// Содержательные строки с исходными номерами; маркеры исключения разбираются только в текущем документе.
export function contentLines(markdown: string, honorIgnores: boolean): { lines: SourceLine[]; problems: string[] } {
  const lines: SourceLine[] = []
  const problems: string[] = []
  let openedAt = 0

  for (const [index, raw] of markdown.split('\n').entries()) {
    const line = index + 1
    const text = raw.trim()

    if (honorIgnores) {
      const ignore = IGNORE.exec(text)
      if (ignore) {
        if (openedAt) problems.push(`Исключение duplicate-check на строке ${line} вложено в исключение со строки ${openedAt}.`)
        else {
          openedAt = line
          if (!ignore[1]?.trim()) problems.push(`Исключение duplicate-check на строке ${line} без причины.`)
        }
        continue
      }
      if (END.test(text)) {
        if (openedAt) {
          openedAt = 0
          lines.push({ line, text: null })
        } else problems.push(`Закрывающий маркер duplicate-check на строке ${line} без открывающего.`)
        continue
      }
      if (COMMENT.test(text) && text.includes('duplicate-check')) {
        problems.push(`Некорректный маркер duplicate-check на строке ${line}: допустимы только «<!-- duplicate-check:ignore причина -->» и «<!-- duplicate-check:end -->».`)
        continue
      }
      if (openedAt) continue
    }

    if (text === '' || text.startsWith('```') || COMMENT.test(text)) continue
    lines.push({ line, text })
  }
  if (openedAt) problems.push(`Исключение duplicate-check со строки ${openedAt} не закрыто.`)

  return { lines, problems }
}

const inside = (inner: Range, outer: Range): boolean => outer.from <= inner.from && inner.to <= outer.to

// Максимальные прогоны совпадающих подряд строк: прогон начинается там, где предыдущая пара строк не совпала.
export function findDuplicates(current: SourceLine[], previous: SourceLine[]): Duplicate[] {
  const same = (i: number, j: number): boolean => current[i].text !== null && current[i].text === previous[j].text
  const found: Duplicate[] = []

  for (let i = 0; i < current.length; i++) {
    for (let j = 0; j < previous.length; j++) {
      if (!same(i, j) || (i > 0 && j > 0 && same(i - 1, j - 1))) continue

      let length = 0
      let chars = 0
      while (i + length < current.length && j + length < previous.length && same(i + length, j + length)) chars += current[i + length++].text!.length
      if (length < MIN_LINES || chars < MIN_CHARS) continue

      found.push({ current: { from: current[i].line, to: current[i + length - 1].line }, previous: { from: previous[j].line, to: previous[j + length - 1].line } })
    }
  }

  return found
    .filter(item => !found.some(other => other !== item && inside(item.current, other.current) && inside(item.previous, other.previous)))
    .sort((a, b) => a.current.from - b.current.from || a.previous.from - b.previous.from || a.current.to - b.current.to || a.previous.to - b.previous.to)
}
