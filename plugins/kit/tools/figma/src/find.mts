import * as cache from './cache.mts'
import { lookup, stamp, type Context } from './context.mts'
import { describe } from './describe.mts'
import { CliError } from './errors.mts'
import { select } from './read.mts'

const FOUND_MAX = 20
const PAGES_MAX = 20

const matches = (node: any, needle: string): boolean =>
  String(node.characters ?? '').toLowerCase().includes(needle) || (node.children ?? []).some((child: any) => child.visible !== false && matches(child, needle))

export function find(ctx: Context, query: string, file?: string): object {
  const needle = query.toLowerCase()
  const items = new Map<string, object>()
  const missing: string[] = []
  let indexCached = true
  let cachedAt: string | null = null
  for (const key of file ? [file] : cache.files(ctx.dir)) {
    const all = cache.entries(ctx.dir, key)
    const index = cache.readIndex(ctx.dir, key)
    cachedAt ??= all[0]?.fetchedAt ?? null
    indexCached &&= Boolean(index)
    for (const entry of all) {
      const page = entry.kind === 'page' ? entry.document.name : null
      for (const top of entry.kind === 'page' ? entry.document.children ?? [] : [entry.document]) {
        if (items.has(`${key}/${top.id}`)) continue
        if (String(top.name).toLowerCase().includes(needle) || matches(top, needle)) items.set(`${key}/${top.id}`, { file: key, node: top.id, name: top.name, page })
      }
    }
    const loaded = new Set(all.filter(entry => entry.kind === 'page').map(entry => entry.nodeId))
    missing.push(...(index?.document.children ?? []).filter((page: any) => !loaded.has(page.id)).map((page: any) => page.name))
  }
  return {
    result: 'ok', items: [...items.values()].slice(0, FOUND_MAX), total: items.size,
    notCachedPages: missing.slice(0, PAGES_MAX), moreNotCachedPages: Math.max(0, missing.length - PAGES_MAX),
    ...(!indexCached && { pagesUnknown: true }),
    ...stamp(ctx, cachedAt),
  }
}

export function read(ctx: Context, ids: string[], options: { file?: string; depth?: number; maxBytes?: number }): object {
  if (!ids.length) throw new CliError('Укажите id узла.', 'usage', 2)
  const found = ids.map(id => lookup(ctx, id, options.file))
  const versions = new Set(found.map(item => item.entry.version))
  return select(found.map(item => describe(item.node, item.entry.styles)), {
    depth: options.depth, maxBytes: options.maxBytes,
    extra: { ...(versions.size > 1 && { mixedVersions: true }), ...stamp(ctx, found.map(item => item.entry.fetchedAt).sort()[0]) },
  })
}
