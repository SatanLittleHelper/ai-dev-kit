import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENTS, GIT_URL_RE, KINDS, SHA_RE, isObject, nameOf, type Finding } from './types.mts'

const REGISTRY = 'registry/components.json'
const TOKEN = /^[a-zA-Z][a-zA-Z0-9-]*$/
const AGENT_WORD = /(?:^|[^\w-])(claude|codex|opencode)(?:$|[^\w-])/i

function isLocalPath(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('./') && !value.split('/').includes('..')
}

function isPin(value: unknown): boolean {
  return isObject(value) && Object.keys(value).length === 2
    && typeof value.url === 'string' && GIT_URL_RE.test(value.url)
    && typeof value.sha === 'string' && SHA_RE.test(value.sha)
}

function readRegistry(root: string): { text: string } | { error: string } {
  try {
    return { text: readFileSync(join(root, REGISTRY), 'utf8') }
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    const reason = err.code === 'ENOENT' ? 'файл не найден'
      : err.code === 'EISDIR' ? 'это каталог вместо файла' : `ошибка чтения: ${err.message}`
    return { error: `${REGISTRY}: ${reason}` }
  }
}

export function loadRegistry(root: string): { ok: true; entries: unknown[] } | { ok: false; message: string } {
  const file = readRegistry(root)
  if ('error' in file) return { ok: false, message: file.error }

  try {
    const doc: unknown = JSON.parse(file.text)
    if (!isObject(doc)) return { ok: false, message: `${REGISTRY}: корень должен быть объектом` }
    if (doc.version === undefined) return { ok: false, message: `${REGISTRY}: отсутствует поле version` }
    if (!Array.isArray(doc.components)) return { ok: false, message: `${REGISTRY}: components должен быть массивом` }
    return { ok: true, entries: doc.components }
  } catch (error) {
    return { ok: false, message: `${REGISTRY}: JSON не разбирается (${(error as Error).message})` }
  }
}

function sourceError(kind: unknown, source: unknown): string | undefined {
  if (kind === 'external-plugin') {
    if (!isPin(source)) return 'source внешнего плагина должен быть {url: https://github.com/…git, sha: 40 hex}'
  } else if (kind === 'external-tool') {
    if (!isObject(source) || typeof source.marketplace !== 'string' || typeof source.repo !== 'string') {
      return 'source внешнего инструмента должен быть {marketplace, repo}'
    }
  } else if (!isLocalPath(source)) {
    return 'source должен быть путём «./…» внутри корня'
  }
}

function overrideSourceError({ kind, agent, source }: { kind: unknown; agent: string; source: unknown }): string | undefined {
  if (kind === 'external-tool') return 'оверрайд source не поддерживается'
  if (kind === 'external-plugin') {
    if (agent !== 'codex') return 'оверрайд source для внешнего плагина поддерживается только в codex'
    if (!isPin(source)) return 'ожидался канонический пин {url, sha}'
  } else if (!isLocalPath(source)) {
    return 'ожидалась строка-путь «./…»'
  }
}

function deliveryErrors(kind: unknown, delivery: unknown): string[] {
  if (delivery === undefined) return []
  if (!isObject(delivery)) return ['delivery должен быть объектом']

  const errors: string[] = []
  for (const [agent, value] of Object.entries(delivery)) {
    if (!(AGENTS as readonly string[]).includes(agent)) errors.push(`неизвестный канал delivery «${agent}»`)
    if (typeof value === 'boolean') continue
    const field = `delivery.${agent}`
    if (!isObject(value)) {
      errors.push(`значение ${field} обязано быть false|true|объект`)
      continue
    }
    if ('source' in value) {
      const reason = overrideSourceError({ kind, agent, source: value.source })
      if (reason) errors.push(`поле source в ${field} — ${reason}`)
    }
    if ('skillsFrom' in value && !isLocalPath(value.skillsFrom)) {
      errors.push(`поле skillsFrom в ${field} — путь «./…» внутри корня`)
    }
    if ('strict' in value && typeof value.strict !== 'boolean') errors.push(`поле strict в ${field} — boolean`)
    if ('skills' in value && !(Array.isArray(value.skills) && value.skills.every(skill => typeof skill === 'string'))) {
      errors.push(`поле skills в ${field} — массив строк`)
    }
  }
  return errors
}

export function checkSchema(entries: unknown[]): Finding[] {
  const findings: Finding[] = []
  const fail = (message: string): void => { findings.push({ check: 'registry-schema', message }) }
  const seen = new Set<string>()
  const duplicates = new Set<string>()

  for (const [index, entry] of entries.entries()) {
    if (!isObject(entry)) {
      fail(`запись №${index + 1} в components — ожидался объект`)
      continue
    }

    const { id, kind, source, delivery } = entry
    const who = typeof id === 'string' ? `«${id}»` : `№${index + 1}`
    const prefix = kind === 'tool' || kind === 'rule' ? `${kind}:` : ''
    if (typeof id === 'string') {
      if (seen.has(id)) duplicates.add(id)
      seen.add(id)
    }
    if (typeof id !== 'string' || !id.startsWith(prefix) || !TOKEN.test(id.slice(prefix.length))) {
      fail(`запись ${who}: id вне конвенции A1${prefix ? ` (ожидается префикс «${prefix}»)` : ''}`)
    }
    if (typeof kind !== 'string' || !KINDS.includes(kind)) {
      fail(`запись ${who}: kind «${nameOf(kind)}» вне набора ${KINDS.join(', ')}`)
    }

    const reason = sourceError(kind, source)
    if (reason) fail(`запись ${who}: ${reason}`)
    for (const error of deliveryErrors(kind, delivery)) fail(`запись ${who}: ${error}`)
    for (const field of ['title', 'description'] as const) {
      const value = entry[field]
      if (typeof value === 'string' && AGENT_WORD.test(value)) fail(`запись ${who}: поле ${field} содержит имя агента`)
    }
  }

  if (duplicates.size) fail(`дубликат id в реестре: ${[...duplicates].join(', ')}`)
  return findings
}
