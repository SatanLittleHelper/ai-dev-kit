import * as cache from './cache.mts'
import { stamp, writing, type Context } from './context.mts'
import { parseLink } from './link.mts'
import { fetchIndex, fetchNodes } from './pull.mts'

const newest = (ctx: Context, key?: string): string | null =>
  (key ? [key] : cache.files(ctx.dir)).flatMap(item => cache.entries(ctx.dir, item).map(entry => entry.fetchedAt)).sort().at(-1) ?? null

export async function status(ctx: Context): Promise<object> {
  const token = Boolean(ctx.deps.env.FIGMA_TOKEN)
  const files = []
  for (const key of cache.files(ctx.dir)) {
    const remote = token ? await ctx.api.meta(key) : undefined
    files.push({
      file: key, ...(remote?.last_touched_at && { touchedAt: remote.last_touched_at }),
      entries: cache.entries(ctx.dir, key).map(entry => ({
        node: entry.nodeId, name: entry.document.name, fetchedAt: entry.fetchedAt,
        outdated: remote?.version && entry.version ? remote.version !== entry.version : null,
      })),
    })
  }
  return { result: 'ok', token, files, ...stamp(ctx, newest(ctx)) }
}

export async function refresh(ctx: Context, raw: string): Promise<object> {
  const { fileKey: key } = parseLink(raw)
  return writing(ctx, async () => {
    const all = cache.entries(ctx.dir, key)
    const fetched: cache.Entry[] = []
    for (const page of all.filter(entry => entry.kind === 'page')) fetched.push(...await fetchNodes(ctx, key, [page.nodeId]))
    const nodes = all.filter(entry => entry.kind === 'node').map(entry => entry.nodeId)
    if (nodes.length) fetched.push(...await fetchNodes(ctx, key, nodes))
    // список страниц перекачивается, только если файл изменился: это ещё один запрос
    const index = cache.readIndex(ctx.dir, key)
    if (index && fetched.some(entry => entry.version !== index.version)) await fetchIndex(ctx, key)
    return { result: 'ok', file: key, refreshed: all.length, ...stamp(ctx, newest(ctx, key)) }
  })
}

export async function clean(ctx: Context, file?: string): Promise<object> {
  return writing(ctx, async () => {
    cache.clear(ctx.dir, file)
    return { result: 'ok', ...stamp(ctx, newest(ctx)) }
  })
}
