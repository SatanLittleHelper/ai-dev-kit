import { conv, newLosses, tidy, type Losses } from './core.mts'
import { find, parse } from './dom.mts'

export function convertHtml(source: string): { markdown: string; losses: Losses } {
  const root = parse(source)
  const losses = newLosses()
  const picked = find(root, 'main') ?? find(root, 'article')
  if (picked) return { markdown: tidy(conv(picked, { strip: false, losses })), losses }
  losses.containerFallback = true
  return { markdown: tidy(conv(find(root, 'body') ?? root, { strip: true, losses })), losses }
}
