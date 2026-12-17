export interface El {
  tag: string
  attrs: Record<string, string>
  children: Node[]
}
export type Node = El | string

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col', 'source', 'ri:attachment', 'ri:url', 'ri:page', 'ri:user'])
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const TOKEN = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<![^>]*>|<\?[\s\S]*?\?>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+|<)/g

export function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[entity.toLowerCase()] ?? whole
  })
}

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const match of source.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    attrs[match[1].toLowerCase()] = decode(match[2] ?? match[3] ?? match[4] ?? '')
  }
  return attrs
}

export function parse(html: string): El {
  const root: El = { tag: '#root', attrs: {}, children: [] }
  const stack: El[] = [root]
  const lower = html.toLowerCase()
  const re = new RegExp(TOKEN.source, 'g')
  for (let match = re.exec(html); match; match = re.exec(html)) {
    const top = stack[stack.length - 1]
    if (match[1] !== undefined) {
      top.children.push({ tag: '#cdata', attrs: {}, children: [match[1]] })
    } else if (match[2]) {
      const at = stack.map(el => el.tag).lastIndexOf(match[2].toLowerCase())
      if (at > 0) stack.length = at
    } else if (match[3]) {
      const tag = match[3].toLowerCase()
      const el: El = { tag, attrs: parseAttrs(match[4]), children: [] }
      top.children.push(el)
      if (tag === 'script' || tag === 'style') {
        const end = lower.indexOf(`</${tag}`, re.lastIndex)
        re.lastIndex = end === -1 ? html.length : end
        stack.push(el)
      } else if (!VOID.has(tag) && !/\/\s*$/.test(match[4])) {
        stack.push(el)
      }
    } else if (match[5] !== undefined) {
      top.children.push(match[5])
    }
  }
  return root
}

export const find = (el: El, tag: string): El | undefined => {
  for (const child of el.children) {
    if (typeof child === 'string') continue
    if (child.tag === tag) return child
    const nested = find(child, tag)
    if (nested) return nested
  }
  return undefined
}

export function rawText(node: Node): string {
  if (typeof node === 'string') return decode(node)
  if (node.tag === '#cdata') return String(node.children[0] ?? '')
  return node.children.map(rawText).join('')
}

export const oneLine = (text: string): string => text.replace(/\s*\n+\s*/g, ' ').trim()

export const fence = (lang: string, code: string): string => `\n\n\`\`\`${lang}\n${code.replace(/\n+$/, '')}\n\`\`\`\n\n`
