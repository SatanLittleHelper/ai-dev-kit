import { decode, fence, oneLine, rawText, type El, type Node } from './dom.mts'

export interface Losses {
  attachments: number
  unknownMacros: Record<string, number>
  containerFallback: boolean
  complexCells: number
}

export interface Ctx {
  strip: boolean
  losses: Losses
  extension?: (node: El, c: Ctx) => string | undefined
}

const CHROME = new Set(['nav', 'header', 'footer', 'aside'])
const ROLES = new Set(['navigation', 'banner', 'contentinfo'])
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'body', 'figure', 'figcaption', 'header', 'footer', 'aside', 'nav', 'details', 'summary', 'ac:rich-text-body'])

export const newLosses = (): Losses => ({ attachments: 0, unknownMacros: {}, containerFallback: false, complexCells: 0 })

function list(node: El, c: Ctx): string {
  const items = node.children.filter((child): child is El => typeof child !== 'string' && child.tag === 'li')
  const lines = items.map((li, index) => {
    const text = li.children.map(child => conv(child, c)).join('').trim().replace(/\n{2,}/g, '\n')
      .split('\n').map((line, n) => (n === 0 ? line : `  ${line}`)).join('\n')
    return `${node.tag === 'ol' ? `${index + 1}.` : '-'} ${text}`
  })
  return `\n\n${lines.join('\n')}\n\n`
}

function table(node: El, c: Ctx): string {
  const rows: El[] = []
  const walk = (el: El): void => {
    for (const child of el.children) {
      if (typeof child === 'string' || child.tag === 'table') continue
      if (child.tag === 'tr') rows.push(child)
      else walk(child)
    }
  }
  walk(node)
  const grid = rows.map(tr => tr.children
    .filter((child): child is El => typeof child !== 'string' && (child.tag === 'td' || child.tag === 'th'))
    .map(cell => {
      const text = oneLine(cell.children.map(child => conv(child, c)).join('')).replace(/\|/g, '\\|')
      const merged = Number(cell.attrs.colspan ?? 1) > 1 || Number(cell.attrs.rowspan ?? 1) > 1
      if (merged) c.losses.complexCells += 1
      return merged ? `${text} [ячейка объединена]` : text
    }))
  if (grid.length === 0) return ''
  const width = Math.max(...grid.map(row => row.length))
  const line = (row: string[]): string => `| ${[...row, ...Array<string>(width - row.length).fill('')].join(' | ')} |`
  return `\n\n${[line(grid[0]), line(Array<string>(width).fill('---')), ...grid.slice(1).map(line)].join('\n')}\n\n`
}

export function conv(node: Node, c: Ctx): string {
  if (typeof node === 'string') return decode(node).replace(/\s+/g, ' ')
  const { tag, attrs } = node
  if (tag === 'script' || tag === 'style' || tag === 'noscript') return ''
  if (c.strip && (CHROME.has(tag) || ROLES.has(attrs.role ?? ''))) return ''
  const handled = c.extension?.(node, c)
  if (handled !== undefined) return handled
  const kids = (): string => node.children.map(child => conv(child, c)).join('')
  const heading = /^h([1-6])$/.exec(tag)
  if (heading) return `\n\n${'#'.repeat(Number(heading[1]))} ${oneLine(kids())}\n\n`
  if (BLOCK.has(tag)) return `\n\n${kids().trim()}\n\n`
  switch (tag) {
    case '#cdata': return String(node.children[0] ?? '').replace(/\s+/g, ' ')
    case 'br': return '\n'
    case 'hr': return '\n\n---\n\n'
    case 'strong': case 'b': { const text = kids().trim(); return text ? `**${text}**` : '' }
    case 'em': case 'i': { const text = kids().trim(); return text ? `*${text}*` : '' }
    case 'code': { const text = kids().trim(); return text ? `\`${text}\`` : '' }
    case 'a': { const text = kids().trim(); return attrs.href ? `[${text || attrs.href}](${attrs.href})` : text }
    case 'img': return attrs.src ? `![${attrs.alt ?? ''}](${attrs.src})` : ''
    case 'pre': return fence(attrs['data-language'] ?? /language-([\w+-]+)/.exec(attrs.class ?? '')?.[1] ?? '', rawText(node))
    case 'blockquote': return `\n\n${kids().trim().split('\n').map(line => `> ${line}`.trimEnd()).join('\n')}\n\n`
    case 'ul': case 'ol': return list(node, c)
    case 'table': return table(node, c)
    default: return kids()
  }
}

export const tidy = (markdown: string): string => {
  const text = markdown.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return text ? `${text}\n` : ''
}
