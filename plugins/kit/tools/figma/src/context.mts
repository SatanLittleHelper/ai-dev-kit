import { createApi, type Api, type Fetch } from './api.mts'
import * as cache from './cache.mts'
import { CliError } from './errors.mts'

export interface Deps { cwd: string; env: NodeJS.ProcessEnv; fetch: Fetch; now: () => Date; git?: cache.Git }

export interface Context { base: string; dir: string; api: Api; deps: Deps }

export function context(deps: Deps): Context {
  const base = cache.baseDir(deps.cwd, deps.git)
  const dir = cache.cacheDir(base)
  const api = createApi(deps.env.FIGMA_TOKEN, deps.fetch, () => cache.spend(dir, deps.now()))
  return { base, dir, api, deps }
}

// Всякая запись идёт под защитой от коммита и под блокировкой.
export async function writing<T>(ctx: Context, action: () => Promise<T>): Promise<T> {
  cache.protect(ctx.base, ctx.deps.git)
  const release = cache.lock(ctx.dir)
  try {
    return await action()
  } finally {
    release()
  }
}

export const stamp = (ctx: Context, cachedAt: string | null) => ({ cachedAt, requestsThisMonth: cache.spent(ctx.dir, ctx.deps.now()) })

export interface Found { key: string; entry: cache.Entry; node: any }

const search = (node: any, id: string): any => {
  if (node.id === id) return node
  for (const child of node.children ?? []) {
    const found = search(child, id)
    if (found) return found
  }
}

export function inFile(ctx: Context, key: string, nodeId: string): Found | undefined {
  for (const entry of cache.entries(ctx.dir, key)) {
    const node = search(entry.document, nodeId)
    if (node) return { key, entry, node }
  }
}

export function lookup(ctx: Context, nodeId: string, file?: string): Found {
  const found = (file ? [file] : cache.files(ctx.dir)).flatMap(key => inFile(ctx, key, nodeId) ?? [])
  if (found.length > 1) throw new CliError(`Узел ${nodeId} есть в нескольких файлах: укажите --file ${found.map(item => item.key).join(' | ')}.`, 'ambiguous', 2)
  if (!found.length) throw new CliError(`Узла ${nodeId} нет в кэше: выполните pull <ссылка>.`, 'not-found')
  return found[0]
}
