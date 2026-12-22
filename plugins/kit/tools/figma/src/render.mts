import { existsSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import * as cache from './cache.mts'
import { lookup, stamp, writing, type Context, type Found } from './context.mts'
import { CliError } from './errors.mts'

// Пока не проверено на изменённом файле, что Figma отдаёт именно прошлую версию.
export const VERSION_VERIFIED = false

export interface Rendered { node: string; path: string; version: string | null }

export async function renderFound(ctx: Context, found: Found[], format: 'png' | 'svg'): Promise<Rendered[]> {
  const path = (item: Found) => cache.renderPath(ctx.dir, item.key, item.node, item.entry, format)
  const groups = new Map<string, Found[]>()
  for (const item of found.filter(item => !existsSync(path(item)))) {
    const group = `${item.key} ${item.entry.version ?? ''}`
    groups.set(group, [...groups.get(group) ?? [], item])
  }
  const failed: string[] = []
  for (const group of groups.values()) {
    const { key, entry } = group[0]
    const urls = await ctx.api.images(key, group.map(item => item.node.id), format, entry.version)
    for (const item of group) {
      const url = urls[item.node.id]
      if (url) cache.write(path(item), await ctx.api.download(url))
      else failed.push(item.node.id)
    }
  }
  if (failed.length) throw new CliError(`Figma не отрендерила узлы: ${failed.join(', ')}. Остальные сохранены.`, 'render')
  return found.map(item => ({ node: item.node.id, path: relative(ctx.base, path(item)), version: item.entry.version ?? null }))
}

export async function render(ctx: Context, ids: string[], format: 'png' | 'svg', file?: string): Promise<object> {
  if (!ids.length) throw new CliError('Укажите id узла.', 'usage', 2)
  return writing(ctx, async () => {
    const found = ids.map(id => lookup(ctx, id, file))
    const images = await renderFound(ctx, found, format)
    return {
      result: 'ok', base: ctx.base, images,
      ...(!VERSION_VERIFIED || found.some(item => !item.entry.version) ? { unverified: true } : {}),
      ...(new Set(found.map(item => item.entry.version)).size > 1 && { mixedVersions: true }),
      ...stamp(ctx, found.map(item => item.entry.fetchedAt).sort()[0]),
    }
  })
}

const imageRefs = (node: any): string[] => [
  ...(node.fills ?? []).flatMap((paint: any) => paint.type === 'IMAGE' && paint.imageRef ? [paint.imageRef] : []),
  ...(node.children ?? []).flatMap(imageRefs),
]

export async function fills(ctx: Context, ids: string[], file?: string): Promise<object> {
  if (!ids.length) throw new CliError('Укажите id узла.', 'usage', 2)
  return writing(ctx, async () => {
    const found = ids.map(id => lookup(ctx, id, file))
    const paths: string[] = []
    for (const key of new Set(found.map(item => item.key))) {
      const refs = [...new Set(found.filter(item => item.key === key).flatMap(item => imageRefs(item.node)))]
      const stored = (ref: string) => join(ctx.dir, key, 'fills', cache.safe(ref))
      const missing = refs.filter(ref => !existsSync(stored(ref)))
      if (missing.length) {
        const urls = await ctx.api.fills(key)
        for (const ref of missing) {
          if (!urls[ref]) throw new CliError(`Figma не отдала картинку ${ref}: приложите файл вручную.`, 'access')
          cache.write(stored(ref), await ctx.api.download(urls[ref]))
        }
      }
      paths.push(...refs.map(ref => relative(ctx.base, stored(ref))))
    }
    return { result: 'ok', base: ctx.base, images: paths, ...stamp(ctx, found.map(item => item.entry.fetchedAt).sort()[0]) }
  })
}

export const readRender = (ctx: Context, rendered: Rendered): Buffer => readFileSync(join(ctx.base, rendered.path))
