import { conv, newLosses, tidy, type Ctx, type Losses } from './core.mts'
import { fence, find, oneLine, parse, rawText, type El } from './dom.mts'

const KNOWN_BODY = new Set(['info', 'note', 'warning', 'tip', 'panel', 'expand', 'section', 'column', 'excerpt'])

function macro(node: El, c: Ctx): string {
  const name = node.attrs['ac:name'] ?? 'unknown'
  const child = (tag: string): El | undefined => node.children.find((item): item is El => typeof item !== 'string' && item.tag === tag)
  const plain = child('ac:plain-text-body')
  const rich = child('ac:rich-text-body')
  if (name === 'code' || name === 'noformat') {
    const lang = node.children.find((item): item is El => typeof item !== 'string' && item.tag === 'ac:parameter' && item.attrs['ac:name'] === 'language')
    return fence(lang ? rawText(lang).trim() : '', plain ? rawText(plain) : '')
  }
  const body = rich ? conv(rich, c).trim() : plain ? rawText(plain).trim() : ''
  if (KNOWN_BODY.has(name)) return `\n\n${body}\n\n`
  c.losses.unknownMacros[name] = (c.losses.unknownMacros[name] ?? 0) + 1
  return `\n\n[макрос: ${name}]${body ? `\n\n${body}` : ''}\n\n`
}

function extension(node: El, c: Ctx): string | undefined {
  switch (node.tag) {
    case 'ac:structured-macro': return macro(node, c)
    case 'ac:image': {
      const attachment = find(node, 'ri:attachment')
      const url = find(node, 'ri:url')
      const alt = node.attrs['ac:alt'] ?? ''
      if (attachment) {
        c.losses.attachments += 1
        const name = attachment.attrs['ri:filename'] ?? ''
        return `![${alt || name}](вложение: ${name})`
      }
      return url ? `![${alt}](${url.attrs['ri:value'] ?? ''})` : ''
    }
    case 'ac:link': {
      const attachment = find(node, 'ri:attachment')
      const body = find(node, 'ac:link-body') ?? find(node, 'ac:plain-text-link-body')
      const name = attachment?.attrs['ri:filename'] ?? find(node, 'ri:page')?.attrs['ri:content-title'] ?? ''
      const text = body ? oneLine(conv(body, c)) : name
      if (!attachment) return text
      c.losses.attachments += 1
      return `[${text}](вложение: ${name})`
    }
    case 'ac:parameter': case 'ri:attachment': case 'ri:url': case 'ri:page': case 'ri:user': return ''
    default: return undefined
  }
}

export function convertConfluence(source: string): { markdown: string; losses: Losses } {
  const losses = newLosses()
  return { markdown: tidy(conv(parse(source), { strip: false, losses, extension })), losses }
}
