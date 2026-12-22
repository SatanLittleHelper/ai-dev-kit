import { CliError } from './errors.mts'

export type Fetch = (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>

export interface Api {
  index(key: string): Promise<any>
  nodes(key: string, ids: string[]): Promise<any>
  images(key: string, ids: string[], format: 'png' | 'svg', version?: string): Promise<Record<string, string | null>>
  fills(key: string): Promise<Record<string, string>>
  meta(key: string): Promise<{ version?: string; last_touched_at?: string }>
  download(url: string): Promise<Buffer>
}

const BASE = 'https://api.figma.com/v1'

// spend вызывается на каждый отправленный запрос Tier 1.
export function createApi(token: string | undefined, fetch: Fetch, spend: () => void): Api {
  const clean = (text: string) => token ? text.replaceAll(token, '<token>') : text

  async function send(url: string, headers?: Record<string, string>): Promise<Response> {
    try {
      return await fetch(url, headers && { headers })
    } catch (error) {
      throw new CliError(`Не удалось обратиться к Figma: ${clean((error as Error).message)}`, 'network')
    }
  }

  async function call(path: string, tier1: boolean): Promise<any> {
    if (!token) throw new CliError('Задайте переменную окружения FIGMA_TOKEN (права file_content:read и file_metadata:read).', 'needs-input', 2)
    if (tier1) spend()
    const response = await send(`${BASE}/${path}`, { 'X-Figma-Token': token })
    const text = await response.text()
    let body: any = {}
    try { body = JSON.parse(text) } catch { /* тело ошибки бывает не JSON */ }
    if (response.ok) return body
    const reason = clean(String(body.err ?? body.message ?? `HTTP ${response.status}`))
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after')) || undefined
      throw new CliError(`Лимит запросов Figma исчерпан${retryAfter ? `, повторить через ${retryAfter} с` : ''}.`, 'rate-limit', 1, { retryAfter })
    }
    if (response.status === 401 || /token/i.test(reason)) throw new CliError(`Figma отклонила FIGMA_TOKEN: ${reason}. Проверьте токен и его права.`, 'needs-input', 2)
    if (/version/i.test(reason)) throw new CliError(`Версия макета недоступна: ${reason}. Выполните refresh.`, 'version')
    if (response.status === 403) throw new CliError(`Нет доступа: ${reason}.`, 'access')
    if (response.status === 404) throw new CliError(`Не найдено в Figma: ${reason}.`, 'not-found')
    throw new CliError(`Figma ответила ошибкой: ${reason}.`, 'api')
  }

  return {
    index: key => call(`files/${key}?depth=2`, true),
    nodes: (key, ids) => call(`files/${key}/nodes?${new URLSearchParams({ ids: ids.join(',') })}`, true),
    images: async (key, ids, format, version) => {
      const query = new URLSearchParams({ ids: ids.join(','), format, ...(format === 'png' && { scale: '2' }), ...(version && { version }) })
      const body = await call(`images/${key}?${query}`, true)
      if (body.err) throw new CliError(`Figma не отрендерила узлы: ${clean(String(body.err))}.`, 'render')
      return body.images ?? {}
    },
    fills: async key => (await call(`files/${key}/images`, false)).meta?.images ?? {},
    meta: async key => {
      const body = await call(`files/${key}/meta`, false)
      return body.file ?? body
    },
    // Ссылки на картинки подписаны и ведут на чужой домен: токен туда не отправляется.
    download: async url => {
      const response = await send(url)
      if (!response.ok) throw new CliError(`Не удалось скачать картинку: HTTP ${response.status}.`, 'network')
      return Buffer.from(await response.arrayBuffer())
    },
  }
}
