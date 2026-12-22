import { loadConfig } from './config.mts'
import { decode } from './dom.mts'
import { BASE_URL_QUESTION, TOKEN_QUESTION, json, needsInput, type NeedsInput } from './envelope.mts'
import { CliError, EXIT, cut } from './errors.mts'
import type { Deps } from './fetch.mts'
import { get, isSecure, type Auth } from './net.mts'
import { fit } from './outline.mts'

const WORDS_MAX = 8
const SHOW_ITEMS = 10
const FETCH_LIMIT = 20
const EXCERPT_MAX = 160
// Больше реального лимита заголовков Confluence (255), но достаточно, чтобы десяток гигантских заголовков гарантированно превысил 8 КБ и fit их урезал.
const TITLE_MAX = 400

export interface SearchResultItem {
  id: string
  title?: string
  space?: string
  url?: string
  edited?: string
  excerpt?: string
}

export function buildCql(query: string): string {
  const words = query.split(/\s+/u).filter(Boolean)
  if (words.length === 0) throw new CliError('Пустой запрос: передайте ключевые слова', 'usage', EXIT.USAGE)
  if (words.length > WORDS_MAX) throw new CliError(`Запрос из ${words.length} слов слишком длинный: оставьте не больше ${WORDS_MAX}`, 'usage', EXIT.USAGE)
  return `type=page AND ${words.map(word => `text~"${word.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(' AND ')}`
}

const cleanExcerpt = (text: string): string => cut(decode(text.replace(/<[^>]*>/g, ' ')).replace(/\s+/gu, ' ').trim(), EXCERPT_MAX)

function mapResult(raw: unknown): SearchResultItem {
  const source = (raw ?? {}) as Record<string, any>
  const links = (source._links ?? {}) as Record<string, any>
  const item: SearchResultItem = { id: String(source.id ?? '') }
  if (typeof source.title === 'string') item.title = cut(source.title, TITLE_MAX)
  if (typeof source.space?.key === 'string') item.space = source.space.key
  if (typeof links.base === 'string' && typeof links.webui === 'string') item.url = `${links.base.replace(/\/+$/, '')}${links.webui}`
  if (typeof source.version?.when === 'string') item.edited = source.version.when
  if (typeof source.excerpt === 'string' && source.excerpt.trim() !== '') item.excerpt = cleanExcerpt(source.excerpt)
  return item
}

export async function searchPages(query: string, deps: Deps): Promise<Record<string, unknown> | NeedsInput> {
  const cql = buildCql(query)
  const config = loadConfig(deps.cwd)
  if (!config.baseUrl) return needsInput(BASE_URL_QUESTION)
  const token = deps.env.CONFLUENCE_PERSONAL_TOKEN?.trim()
  if (!token) return needsInput(TOKEN_QUESTION)
  if (!isSecure(new URL(config.baseUrl))) throw new CliError('Токен отправляется только по https (http допустим для localhost)', 'insecure', EXIT.USAGE)
  const auth: Auth = { token, email: deps.env.CONFLUENCE_EMAIL?.trim() || undefined }
  const api = config.baseUrl.replace(/\/+$/, '')
  const searchUrl = `${api}/rest/api/content/search?cql=${encodeURIComponent(cql)}&expand=space,version&limit=${FETCH_LIMIT}`
  const data = json((await get(deps.http, searchUrl, auth)).text) ?? {}
  const items = Array.isArray(data.results) ? data.results.map(mapResult) : []
  return fit({ result: 'ok', query: cut(query.trim()) }, 'items', items, SHOW_ITEMS)
}
