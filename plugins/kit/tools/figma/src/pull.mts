import * as cache from './cache.mts'
import { inFile, stamp, writing, type Context, type Found } from './context.mts'
import { CliError } from './errors.mts'
import { parseLink } from './link.mts'

const CHILDREN_MAX = 40

export async function loadIndex(ctx: Context, key: string): Promise<any> {
  const cached = cache.readIndex(ctx.dir, key)
  return cached ?? fetchIndex(ctx, key)
}

export async function fetchIndex(ctx: Context, key: string): Promise<any> {
  const body = await ctx.api.index(key)
  cache.write(cache.indexPath(ctx.dir, key), JSON.stringify(body))
  return body
}

// Узлы одного запроса сохраняются отдельными записями: каждая заменяется атомарно.
export async function fetchNodes(ctx: Context, key: string, ids: string[]): Promise<cache.Entry[]> {
  const body = await ctx.api.nodes(key, ids)
  const missing = ids.filter(id => !body.nodes?.[id]?.document)
  const found = ids.filter(id => body.nodes?.[id]?.document).map(id => {
    const { document, styles } = body.nodes[id]
    const entry: cache.Entry = { nodeId: id, kind: document.type === 'CANVAS' ? 'page' : 'node', version: body.version, fetchedAt: ctx.deps.now().toISOString(), document, styles: styles ?? {} }
    cache.saveEntry(ctx.dir, key, entry)
    return entry
  })
  if (missing.length) throw new CliError(`Figma не нашла узлы: ${missing.join(', ')}.`, 'not-found')
  return found
}

function answer(ctx: Context, found: Found, fromCache: boolean): object {
  const { node, entry, key } = found
  const children = (node.children ?? []).map((item: any) => ({ id: item.id, name: item.name, type: item.type }))
  return {
    result: 'ok', file: key, node: node.id, name: node.name, type: node.type,
    width: node.absoluteBoundingBox?.width, height: node.absoluteBoundingBox?.height,
    fromCache, version: entry.version ?? null,
    children: children.slice(0, CHILDREN_MAX), more: Math.max(0, children.length - CHILDREN_MAX),
    ...stamp(ctx, entry.fetchedAt),
  }
}

export async function pull(ctx: Context, raw: string, options: { page?: string } = {}): Promise<object> {
  const link = parseLink(raw)
  const key = link.fileKey
  return writing(ctx, async () => {
    let id = options.page === undefined ? link.nodeId : undefined
    if (id === undefined) {
      const pages: any[] = (await loadIndex(ctx, key)).document.children
      const names = pages.map(page => page.name).join(', ')
      if (options.page === undefined) throw new CliError(`В ссылке нет node-id. Пришлите ссылку на фрейм или укажите --page. Страницы: ${names}`, 'needs-input', 2)
      id = pages.find(page => page.name === options.page)?.id as string | undefined
      if (!id) throw new CliError(`Страницы «${options.page}» нет. Есть: ${names}`, 'not-found')
    }
    const cached = inFile(ctx, key, id)
    if (cached) return answer(ctx, cached, true)
    const [entry] = await fetchNodes(ctx, key, [id])
    return answer(ctx, { key, entry, node: entry.document }, false)
  })
}
