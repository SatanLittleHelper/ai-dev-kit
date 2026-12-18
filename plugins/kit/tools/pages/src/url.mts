import { createHash } from 'node:crypto'

const TRACKING = /^(utm_|fbclid$|gclid$)/i
const CONFLUENCE_PATH = /\/wiki\/|\/display\/|\/pages\/viewpage\.action|\/spaces\/[^/]+\/pages\/\d+/

export interface Normalized {
  scheme: string
  host: string
  port: string
  path: string
  query: string
  origin: string
}

export type ConfluenceRef = { pageId: string } | { space: string; title: string }

export type Target =
  | { kind: 'confluence'; ref: ConfluenceRef | null }
  | { kind: 'needs-config'; reason: 'no-base-url' | 'origin-mismatch' }
  | { kind: 'web' }

export function normalize(raw: string): Normalized {
  const url = new URL(raw)
  const pairs = [...url.searchParams].filter(([key]) => !TRACKING.test(key)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return {
    scheme: url.protocol.slice(0, -1),
    host: url.hostname,
    port: url.port,
    path: url.pathname.replace(/\/+$/, ''),
    query: new URLSearchParams(pairs).toString(),
    origin: url.origin,
  }
}

const hostPart = (n: Normalized): string => (n.port ? `${n.host}-${n.port}` : n.host).replace(/[^a-z0-9.-]/gi, '_')

const hash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 12)

export const webId = (n: Normalized): string => `web-${hostPart(n)}-${n.scheme[0]}-${hash(`${n.scheme}${n.path}?${n.query}`)}`

export const confluenceId = (n: Normalized, pageId: string): string => `confluence-${n.scheme}-${hostPart(n)}-${pageId}`

export function confluenceRef(raw: string): ConfluenceRef | null {
  const url = new URL(raw)
  const byQuery = url.searchParams.get('pageId')
  if (byQuery && /^\d+$/.test(byQuery)) return { pageId: byQuery }
  const byPath = /\/pages\/(\d+)(?:\/|$)/.exec(url.pathname)
  if (byPath) return { pageId: byPath[1] }
  const display = /\/display\/([^/]+)\/([^/]+)/.exec(url.pathname)
  if (display) return { space: decodeURIComponent(display[1]), title: decodeURIComponent(display[2].replace(/\+/g, ' ')) }
  return null
}

export function classify(raw: string, baseUrl?: string): Target {
  const n = normalize(raw)
  if (baseUrl && normalize(baseUrl).origin === n.origin) return { kind: 'confluence', ref: confluenceRef(raw) }
  const looksConfluence = CONFLUENCE_PATH.test(n.path) || new URL(raw).searchParams.has('pageId')
  if (!looksConfluence) return { kind: 'web' }
  return { kind: 'needs-config', reason: baseUrl ? 'origin-mismatch' : 'no-base-url' }
}
