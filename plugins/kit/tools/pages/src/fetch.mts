import { join } from 'node:path'
import { loadConfig } from './config.mts'
import { CliError, cut } from './errors.mts'
import { convert, type Losses } from './markdown.mts'
import { get, isSecure, type Auth, type Http } from './net.mts'
import { lineCount, withOutline } from './outline.mts'
import { newRevision, protect, revisionPaths, save, type Git, type Io, realIo } from './store.mts'
import { classify, confluenceId, normalize, webId } from './url.mts'

const SHORT = 200
const MACRO_NAMES = 20
const DYNAMIC = /enable javascript|включите javascript|<div id=["'](?:root|app|__next)["']\s*>\s*<\/div>/i

export interface Deps {
  cwd: string
  env: Record<string, string | undefined>
  http: Http
  git?: Git
  io?: Io
  now: () => Date
}

export interface NeedsInput {
  result: 'needs-input'
  question: string
  options?: unknown[]
}

const needsInput = (question: string, options?: unknown[]): NeedsInput => ({ result: 'needs-input', question, ...(options ? { options } : {}) })

function json(text: string): Record<string, any> {
  try {
    return JSON.parse(text) as Record<string, any>
  } catch {
    throw new CliError('Confluence вернул не JSON: проверьте pages.confluence.baseUrl', 'network')
  }
}

export async function fetchPage(rawUrl: string, deps: Deps): Promise<Record<string, unknown> | NeedsInput> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new CliError(`«${cut(rawUrl)}» не похоже на адрес`, 'usage', 2)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new CliError('Поддерживаются только адреса http и https', 'usage', 2)
  if (url.username || url.password) throw new CliError('Адреса с логином или паролем не поддерживаются: уберите их из ссылки', 'usage', 2)

  const config = loadConfig(deps.cwd)
  const target = classify(rawUrl, config.baseUrl)
  if (target.kind === 'needs-config') {
    return needsInput(target.reason === 'no-base-url'
      ? 'Это похоже на ссылку Confluence, но pages.confluence.baseUrl не задан: укажите его в .claude/dev-conventions.json (или .local) и задайте CONFLUENCE_TOKEN.'
      : `Адрес ссылки не совпадает с pages.confluence.baseUrl (${config.baseUrl}): это другая инсталляция Confluence. Задайте для неё baseUrl; токен чужому адресу не отправляется.`)
  }

  let auth: Auth | undefined
  if (target.kind === 'confluence') {
    if (!target.ref) throw new CliError('В ссылке Confluence не найден идентификатор страницы (pageId или /display/<space>/<title>)', 'usage', 2)
    const token = deps.env.CONFLUENCE_TOKEN?.trim()
    if (!token) return needsInput('Задайте CONFLUENCE_TOKEN в окружении терминала (для Confluence Cloud ещё CONFLUENCE_EMAIL); токен не передаётся аргументом.')
    if (!isSecure(new URL(config.baseUrl!))) throw new CliError('Токен отправляется только по https (http допустим для localhost)', 'insecure', 2)
    auth = { token, email: deps.env.CONFLUENCE_EMAIL?.trim() || undefined }
  }

  const n = normalize(rawUrl)
  let id: string
  let title: string
  let markdown: string
  let losses: Losses
  let raw = ''
  let version: number | undefined
  let versionParamIgnored = false

  if (target.kind === 'confluence') {
    const api = config.baseUrl!.replace(/\/+$/, '')
    const ref = target.ref!
    let pageId: string
    if ('pageId' in ref) {
      pageId = ref.pageId
    } else {
      const query = `spaceKey=${encodeURIComponent(ref.space)}&title=${encodeURIComponent(ref.title)}&limit=11`
      const found = (json((await get(deps.http, `${api}/rest/api/content?${query}`, auth)).text).results ?? []) as { id: string; title: string }[]
      if (found.length === 0) throw new CliError(`Страница «${cut(ref.title)}» в пространстве ${ref.space} не найдена`, 'notfound')
      if (found.length > 1) return needsInput('Найдено несколько страниц с таким названием: повторите вызов со ссылкой, где есть pageId', found.slice(0, 10).map(item => ({ id: item.id, title: cut(String(item.title)) })))
      pageId = String(found[0].id)
    }
    const data = json((await get(deps.http, `${api}/rest/api/content/${pageId}?expand=body.storage,version,space`, auth)).text)
    id = confluenceId(n, pageId)
    title = String(data.title ?? pageId)
    version = typeof data.version?.number === 'number' ? data.version.number : undefined
    ;({ markdown, losses } = convert(String(data.body?.storage?.value ?? ''), 'confluence'))
    versionParamIgnored = url.searchParams.has('version') || url.searchParams.has('pageVersion')
  } else {
    raw = (await get(deps.http, rawUrl)).text
    id = webId(n)
    ;({ markdown, losses } = convert(raw, 'html'))
    title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw)?.[1]?.trim() || /^#+ (.+)$/m.exec(markdown)?.[1] || rawUrl
  }

  const plain = markdown.replace(/[#>*`|\-[\]()!_]/g, '').replace(/\s+/g, ' ').trim()
  if (plain.length === 0) throw new CliError('Из страницы не удалось извлечь текст: возможно, она строится JavaScript или требует входа', 'empty')
  const warnings = [...(plain.length < SHORT ? ['short'] : []), ...(DYNAMIC.test(raw) ? ['looksDynamic'] : [])]
  const shownLosses = { ...losses, unknownMacros: Object.fromEntries(Object.entries(losses.unknownMacros).slice(0, MACRO_NAMES)) }

  const meta = { source: rawUrl, fetchedAt: deps.now().toISOString(), title, ...(version !== undefined ? { version } : {}), losses: shownLosses, warnings }
  const revision = newRevision()
  protect(deps.cwd, { autoExclude: config.autoExclude, paths: revisionPaths(id, revision), git: deps.git })
  save(deps.cwd, id, { markdown, meta }, deps.io ?? realIo, revision)
  return withOutline({
    result: 'ok',
    id,
    path: join('tmp', 'pages', id, revision, 'page.md'),
    title: cut(title),
    source: cut(rawUrl),
    bytes: Buffer.byteLength(markdown),
    lines: lineCount(markdown),
    losses: shownLosses,
    warnings,
    ...(versionParamIgnored ? { versionParamIgnored: true } : {}),
  }, markdown)
}
