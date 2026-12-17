import { CliError, mask } from './errors.mts'

const MAX_REDIRECTS = 5
const TIMEOUT_MS = 30_000
const MAX_BODY = 5 * 1024 * 1024
const TEXTUAL = /^(text\/|application\/(json|xhtml\+xml|xml)|application\/[\w.+-]+\+(json|xml))/i
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

export interface HttpResponse {
  status: number
  headers: Record<string, string>
  text: string
}

export type Http = (url: string, init: { headers: Record<string, string> }) => Promise<HttpResponse>

export interface Auth {
  token: string
  email?: string
}

export const realHttp: Http = async (url, init) => {
  const response = await fetch(url, { headers: init.headers, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
  const headers = Object.fromEntries([...response.headers].map(([key, value]) => [key.toLowerCase(), value]))
  if (Number(headers['content-length']) > MAX_BODY) throw new CliError(`Ответ больше ${MAX_BODY / 1024 / 1024} МБ`, 'too-large')
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.length
    if (size > MAX_BODY) throw new CliError(`Ответ больше ${MAX_BODY / 1024 / 1024} МБ`, 'too-large')
    chunks.push(chunk)
  }
  return { status: response.status, headers, text: Buffer.concat(chunks).toString('utf8') }
}

export const isSecure = (url: URL): boolean => url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))

const encoded = (auth: Auth): string | undefined => (auth.email ? Buffer.from(`${auth.email}:${auth.token}`).toString('base64') : undefined)

const authorization = (auth: Auth): string => (auth.email ? `Basic ${encoded(auth)}` : `Bearer ${auth.token}`)

// Всё, что нельзя показывать: токен, значение заголовка и закодированная пара email:токен.
export const secretsOf = (auth?: Auth): string[] => (auth ? [auth.token, authorization(auth), encoded(auth) ?? ''].filter(Boolean) : [])

export async function get(http: Http, url: string, auth?: Auth): Promise<HttpResponse> {
  const fail = (message: string, kind: string): CliError => new CliError(mask(message, ...secretsOf(auth)), kind)
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: HttpResponse
    try {
      response = await http(current, { headers: { Accept: 'text/html,application/json', ...(auth ? { Authorization: authorization(auth) } : {}) } })
    } catch (error) {
      if (error instanceof CliError) throw error
      throw fail(`GET ${current}: ${String(error)}`, 'network')
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.location
      if (!location) throw fail(`GET ${current}: HTTP ${response.status} без Location`, 'network')
      const target = new URL(location, current)
      if (auth) throw fail(`GET ${current}: перенаправление на ${target.origin} на запросе с токеном не выполняется`, 'redirect')
      if (target.protocol !== 'https:') throw fail(`GET ${current}: перенаправление на небезопасный адрес ${target.origin}`, 'redirect')
      current = target.href
      continue
    }
    if (response.status === 401 || response.status === 403) throw fail(`GET ${current}: доступ запрещён (HTTP ${response.status})`, 'access')
    if (response.status === 404) throw fail(`GET ${current}: страница не найдена (HTTP 404)`, 'notfound')
    if (response.status >= 400) throw fail(`GET ${current}: HTTP ${response.status}`, 'network')
    const type = response.headers['content-type']
    if (type && !TEXTUAL.test(type)) throw fail(`GET ${current}: тип содержимого ${type.split(';')[0]} не поддерживается`, 'unsupported')
    if (response.text.length > MAX_BODY) throw fail(`GET ${current}: ответ больше ${MAX_BODY / 1024 / 1024} МБ`, 'too-large')
    return response
  }
  throw fail(`GET ${url}: больше ${MAX_REDIRECTS} перенаправлений`, 'redirect')
}
