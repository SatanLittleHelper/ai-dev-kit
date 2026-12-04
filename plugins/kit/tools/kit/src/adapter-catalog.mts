import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isObject } from './types.mts'

const ADAPTERS = 'registry/adapters.json'
const STATUSES = ['planned', 'ready'] as const
// kebab-case: строчные слова, разделённые дефисом (claude, codex, open-code).
const ID_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/

export type AdapterStatus = (typeof STATUSES)[number]
export type AdapterCatalogEntry = { id: string; name: string; status: AdapterStatus }
export type AdapterCatalogResult =
  | { ok: true; adapters: AdapterCatalogEntry[] }
  | { ok: false; message: string }

export function loadAdapterCatalog(root: string): AdapterCatalogResult {
  let text: string
  try {
    text = readFileSync(join(root, ADAPTERS), 'utf8')
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    const reason = err.code === 'ENOENT' ? 'файл не найден'
      : err.code === 'EISDIR' ? 'это каталог вместо файла' : `ошибка чтения: ${err.message}`
    return { ok: false, message: `${ADAPTERS}: ${reason}` }
  }

  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch (error) {
    return { ok: false, message: `${ADAPTERS}: JSON не разбирается (${(error as Error).message})` }
  }
  if (!Array.isArray(doc) || !doc.every(isObject)) {
    return { ok: false, message: `${ADAPTERS}: ожидался массив объектов` }
  }

  const seen = new Set<string>()
  const adapters: AdapterCatalogEntry[] = []
  for (const [index, entry] of doc.entries()) {
    const { id, name, status } = entry
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      return { ok: false, message: `${ADAPTERS}: запись №${index + 1} — id должен быть kebab-case` }
    }
    if (typeof name !== 'string' || !name) {
      return { ok: false, message: `${ADAPTERS}: запись «${id}» — имя не может быть пустым` }
    }
    if (!(STATUSES as readonly string[]).includes(status as string)) {
      return { ok: false, message: `${ADAPTERS}: запись «${id}» — неизвестный статус «${String(status)}», ожидался ${STATUSES.join(' | ')}` }
    }
    if (seen.has(id)) return { ok: false, message: `${ADAPTERS}: дубликат id «${id}»` }
    seen.add(id)
    adapters.push({ id, name, status: status as AdapterStatus })
  }
  return { ok: true, adapters }
}
