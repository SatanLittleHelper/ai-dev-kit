import type { Described, Description } from './describe.mts'
import { CliError } from './errors.mts'

const DEFAULT_MAX_BYTES = 8000
const LIST_MAX = 10

const height = (node: Described): number => 1 + Math.max(-1, ...(node.children ?? []).map(height))

function prune(node: Described, depth: number, omitted: string[]): Described {
  const { children, ...own } = node
  if (!children) return own
  if (depth > 0) return { ...own, children: children.map(item => prune(item, depth - 1, omitted)) }
  omitted.push(...children.map(item => item.id))
  return { ...own, hiddenChildren: children.length }
}

export function select(described: Description[], options: { depth?: number; maxBytes?: number; extra?: object }): object {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const wanted = Math.min(options.depth ?? Infinity, Math.max(...described.map(item => height(item.node))))
  const fonts = [...new Set(described.flatMap(item => item.fonts))].sort()
  const unsupported = described.flatMap(item => item.unsupported)
  for (let depth = wanted; ; depth--) {
    const omitted: string[] = []
    const nodes = described.map(item => prune(item.node, depth, omitted))
    const truncated = omitted.length > 0 && depth < (options.depth ?? Infinity)
    const answer = {
      result: 'ok', ...options.extra, truncated,
      ...(truncated && { omitted: { total: omitted.length, ids: omitted.slice(0, LIST_MAX) } }),
      fonts,
      unsupported: unsupported.slice(0, LIST_MAX),
      ...(unsupported.length > LIST_MAX && { moreUnsupported: unsupported.length - LIST_MAX }),
      nodes,
    }
    if (Buffer.byteLength(JSON.stringify(answer)) <= maxBytes) return answer
    if (depth <= 0) throw new CliError(`Ответ не помещается в ${maxBytes} байт: увеличьте --max-bytes или читайте по одному узлу.`, 'too-large', 2)
  }
}
