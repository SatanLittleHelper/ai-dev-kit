import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../cli/main.mts'
import { context, writing } from '../src/context.mts'
import { fetchNodes } from '../src/pull.mts'

export const TOKEN = 'figd_secret'
export const KEY = 'KEY'
export const link = (node = '1-2', key = KEY) => `https://www.figma.com/design/${key}/name?node-id=${node}`

export function png(width = 200, height = 100, fill = 0): Buffer {
  const data = Buffer.alloc(33, fill)
  data.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])
  data.writeUInt32BE(width, 16)
  data.writeUInt32BE(height, 20)
  return data
}

export function temp(): string {
  return mkdtempSync(join(tmpdir(), 'figma-'))
}

export function git(cwd: string, ...args: string[]) {
  return spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' })
}

export function repo(ignore = '/tmp/\n'): string {
  const root = temp()
  git(root, 'init', '-q')
  writeFileSync(join(root, '.gitignore'), ignore)
  return root
}

export const box = (width = 100, height = 50, x = 0, y = 0) => ({ x, y, width, height })
export const text = (id: string, characters: string, extra: object = {}) =>
  ({ id, name: characters, type: 'TEXT', characters, absoluteBoundingBox: box(10, 5), style: { fontFamily: 'HSE Sans', fontStyle: 'Regular', fontSize: 16, lineHeightPx: 20 }, ...extra })
export const frame = (id = '1:2', extra: object = {}) =>
  ({ id, name: 'Экран', type: 'FRAME', absoluteBoundingBox: box(), children: [text('1:3', 'Привет')], ...extra })
export const page = (id: string, name: string, children: object[]) => ({ id, name, type: 'CANVAS', children })

export interface Server {
  version: string | undefined
  nodes: Record<string, any>
  styles: Record<string, { name: string }>
  pages: any[]
  images: (ids: string[], format: string) => Record<string, string | null>
  files: Record<string, string | Buffer>
  fail?: (path: string) => { status: number; err?: string; headers?: Record<string, string> } | Error | undefined
  touched: string
}

export interface World {
  cwd: string
  server: Server
  calls: { url: string; headers?: Record<string, string> }[]
  env: NodeJS.ProcessEnv
  now: Date
  run(...argv: string[]): Promise<{ answer: any; exit: number }>
  // только запросы Tier 1
  tier1(): string[]
}

export function world(options: { cwd?: string; server?: Partial<Server>; env?: NodeJS.ProcessEnv } = {}): World {
  const server: Server = {
    version: 'v1',
    nodes: { '1:2': frame() },
    styles: {},
    pages: [page('0:1', 'Макеты', []), page('0:2', 'Иконки', [])],
    images: (ids, format) => Object.fromEntries(ids.map(id => [id, `https://files.example/${format}/${id}`])),
    files: {},
    touched: '2026-12-01T00:00:00Z',
    ...options.server,
  }
  const calls: World['calls'] = []
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers })

  const fetch = async (raw: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url: raw, headers: init?.headers })
    const url = new URL(raw)
    const failure = server.fail?.(url.pathname)
    if (failure instanceof Error) throw failure
    if (failure) return json({ status: failure.status, err: failure.err }, failure.status, failure.headers)
    if (url.hostname !== 'api.figma.com') {
      const [, format, id] = url.pathname.split('/')
      const data = server.files[url.pathname] ?? (format === 'png' ? png() : `<svg id="${decodeURIComponent(id ?? '')}"/>`)
      return new Response(data)
    }
    const ids = url.searchParams.get('ids')?.split(',') ?? []
    if (/\/nodes$/.test(url.pathname)) {
      return json({ version: server.version, nodes: Object.fromEntries(ids.map(id => [id, server.nodes[id] ? { document: server.nodes[id], styles: server.styles } : null])) })
    }
    if (url.pathname.startsWith('/v1/images/')) return json({ err: null, images: server.images(ids, url.searchParams.get('format')!) })
    if (/\/images$/.test(url.pathname)) return json({ meta: { images: { refA: 'https://files.example/fill/a', refB: 'https://files.example/fill/b', other: 'https://files.example/fill/c' } } })
    if (/\/meta$/.test(url.pathname)) return json({ file: { version: server.version, last_touched_at: server.touched } })
    return json({ version: server.version, document: { children: server.pages } })
  }

  const it: World = {
    cwd: options.cwd ?? repo(),
    server,
    calls,
    env: options.env ?? { FIGMA_TOKEN: TOKEN },
    now: new Date('2026-12-10T00:00:00Z'),
    run: (...argv) => run(argv, { cwd: it.cwd, env: it.env, fetch, now: () => { it.now = new Date(it.now.getTime() + 1000); return it.now } }),
    tier1: () => calls.map(call => call.url).filter(url => {
      const { hostname, pathname } = new URL(url)
      return hostname === 'api.figma.com' && (pathname.startsWith('/v1/images/') || /\/v1\/files\/\w+(\/nodes)?$/.test(pathname))
    }),
  }
  return it
}

// одна и та же ветка: в странице версии v1 и отдельно, позже, в версии v2
export async function twoVersions() {
  const w = world({ server: { nodes: { '0:1': page('0:1', 'Макеты', [frame('1:2')]), '1:5': frame('1:5') } } })
  await w.run('pull', link('0-1'))
  w.server.version = 'v2'
  w.server.nodes['1:2'] = frame('1:2', { name: 'Новый экран' })
  const ctx = context({ cwd: w.cwd, env: w.env, now: () => new Date('2027-01-01T00:00:00Z'), fetch: async () => new Response(JSON.stringify({ version: 'v2', nodes: { '1:2': { document: w.server.nodes['1:2'] } } })) })
  await writing(ctx, () => fetchNodes(ctx, 'KEY', ['1:2']))
  return w
}

export async function twoFiles() {
  const w = world()
  await w.run('pull', link('1-2', 'AAA'))
  await w.run('pull', link('1-2', 'BBB'))
  return w
}
