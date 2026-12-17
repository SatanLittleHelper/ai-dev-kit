import { cut } from './errors.mts'

export const RESPONSE_MAX = 8 * 1024
export const OUTLINE_MAX = 80

export interface Heading {
  line: number
  level: number
  title: string
}

export function headings(markdown: string): Heading[] {
  const found: Heading[] = []
  let fenced = false
  markdown.split('\n').forEach((text, index) => {
    if (/^```/.test(text)) {
      fenced = !fenced
      return
    }
    const match = fenced ? null : /^(#{1,6}) +(.+?)\s*$/.exec(text)
    if (match) found.push({ line: index + 1, level: match[1].length, title: match[2] })
  })
  return found
}

// Кладёт в ответ не больше maxItems элементов и не больше limit байт сериализованного ответа; остаток уходит в счётчик more.
export function fit<T extends object>(body: T, key: string, items: unknown[], maxItems: number, limit = RESPONSE_MAX): T & Record<string, unknown> {
  let shown = Math.min(items.length, maxItems)
  const build = (): T & Record<string, unknown> => ({ ...body, [key]: items.slice(0, shown), more: items.length - shown })
  while (shown > 0 && Buffer.byteLength(JSON.stringify(build())) > limit) shown -= 1
  return build()
}

export const lineCount = (markdown: string): number => markdown.split('\n').length - (markdown.endsWith('\n') ? 1 : 0)

export function withOutline<T extends object>(body: T, markdown: string): T & Record<string, unknown> {
  const list = headings(markdown)
  const total = lineCount(markdown)
  const entries = list.map((heading, index) => {
    const next = list.slice(index + 1).find(item => item.level <= heading.level)
    return { line: heading.line, to: next ? next.line - 1 : total, level: heading.level, title: cut(heading.title) }
  })
  return fit(body, 'outline', entries, OUTLINE_MAX)
}
