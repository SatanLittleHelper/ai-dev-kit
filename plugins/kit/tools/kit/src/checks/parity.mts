import { projectClaudeMarketplace, projectCodexMarketplace, projectOpenCode } from '../project.mts'
import { GIT_URL_RE, SHA_RE, isObject, json, nameOf, type Agent, type Check, type Finding, type RegistryEntry } from '../types.mts'

type ChannelRecord = Record<string, unknown>
type ChannelCheck = { check: Check; channel: Agent }
type SourceField = 'url' | 'sha'
type InvalidSourceField = SourceField | 'source'

const SOURCE_FIELDS = ['url', 'sha'] as const
const CODEX = { check: 'parity-codex', channel: 'codex' } as const

// who — уже оформленное имя записи («имя» или №N для нестрочного name, как в diffEntries)
function unsupportedSource(who: string, value: unknown): string {
  return `запись ${who}: неподдерживаемый тип source «${nameOf(value)}» — канал читает только url+sha`
}

function diffSource({ context, name, expected, actual, invalid }: {
  context: ChannelCheck
  name: string
  expected: unknown
  actual: unknown
  invalid?: Set<InvalidSourceField>
}): Finding[] {
  if (invalid?.has('source')) return []

  if (!isObject(expected)) {
    if (actual === expected) return []
    return [{ ...context, message: `запись «${name}»: поле source расходится`, expected: nameOf(expected), actual: nameOf(actual) }]
  }
  if (!isObject(actual)) {
    return [{
      ...context,
      message: `запись «${name}»: поле source — неподдерживаемая форма (ожидался {source:'url', url, sha})`,
      expected: json(expected),
      actual: json(actual),
    }]
  }
  if (actual.source !== 'url') return [{ ...context, message: unsupportedSource(`«${name}»`, actual.source) }]

  const findings: Finding[] = []
  for (const field of SOURCE_FIELDS) {
    if (invalid?.has(field) || expected[field] === actual[field]) continue
    findings.push({
      ...context,
      message: `запись «${name}»: поле source.${field} расходится`,
      expected: nameOf(expected[field]),
      actual: nameOf(actual[field]),
    })
  }
  return findings
}

export function diffEntries({ context, expected, actual, invalidFields }: {
  context: ChannelCheck
  expected: Array<ChannelRecord & { name: string }>
  actual: ChannelRecord[]
  invalidFields?: Map<ChannelRecord, Set<InvalidSourceField>>
}): Finding[] {
  const findings: Finding[] = []
  const byName = new Map<string, ChannelRecord[]>()
  const actualNames: string[] = []
  for (const [index, record] of actual.entries()) {
    const name = record.name
    if (typeof name !== 'string') {
      findings.push({ ...context, message: `запись №${index + 1}: поле name — не строка`, actual: json(name) })
      continue
    }
    actualNames.push(name)
    const group = byName.get(name)
    if (group) group.push(record)
    else byName.set(name, [record])
  }

  for (const record of expected) {
    const { name } = record
    const group = byName.get(name)
    if (!group) {
      findings.push({ ...context, message: `запись «${name}» отсутствует в канале`, expected: name })
      continue
    }
    if (group.length > 1) {
      findings.push({ ...context, message: `запись «${name}» дублируется в канале (${group.length} шт.)`, actual: name })
    }
    const first = group[0]
    for (const [field, value] of Object.entries(record)) {
      if (field === 'name') continue
      if (field === 'source') {
        findings.push(...diffSource({ context, name, expected: value, actual: first.source, invalid: invalidFields?.get(first) }))
      } else if (json(first[field]) !== json(value)) {
        findings.push({ ...context, message: `запись «${name}»: поле ${field} расходится`, expected: json(value), actual: json(first[field]) })
      }
    }
  }

  const expectedNames = new Set(expected.map(record => record.name))
  for (const name of byName.keys()) {
    if (expectedNames.has(name)) continue
    findings.push({
      ...context,
      message: `лишняя запись «${name}» в канале (в реестре не выводится)`,
      expected: [...expectedNames].join(', '),
      actual: actualNames.join(', '),
    })
  }
  return findings
}

export function checkClaude(entries: RegistryEntry[], plugins: ChannelRecord[]): Finding[] {
  return diffEntries({
    context: { check: 'parity-claude', channel: 'claude' },
    expected: projectClaudeMarketplace(entries),
    actual: plugins,
  })
}

export function checkCodex(entries: RegistryEntry[], plugins: ChannelRecord[]): Finding[] {
  const findings: Finding[] = []
  const invalidFields = new Map<ChannelRecord, Set<InvalidSourceField>>()

  for (const [index, plugin] of plugins.entries()) {
    const source = plugin.source
    if (!isObject(source)) continue // Строковый путь или отсутствие поля проверяются по проекции.
    const name = typeof plugin.name === 'string' ? plugin.name : `№${index + 1}`
    const who = typeof plugin.name === 'string' ? `«${name}»` : name
    if (source.source !== 'url') {
      findings.push({ ...CODEX, message: unsupportedSource(who, source.source) })
      invalidFields.set(plugin, new Set(['source']))
      continue
    }

    const invalid = new Set<InvalidSourceField>()
    for (const field of SOURCE_FIELDS) {
      const value = source[field]
      const pattern = field === 'url' ? GIT_URL_RE : SHA_RE
      if (typeof value === 'string' && pattern.test(value)) continue
      const reason = field === 'url' ? 'url не проходит формат https://github.com/…git' : 'sha не полный 40-символьный hex'
      findings.push({ ...CODEX, message: `запись ${who}: ${reason}`, actual: nameOf(value) })
      invalid.add(field)
    }
    if (invalid.size) invalidFields.set(plugin, invalid)
  }

  findings.push(...diffEntries({ context: CODEX, expected: projectCodexMarketplace(entries), actual: plugins, invalidFields }))
  return findings
}

export function checkOpenCode(entries: RegistryEntry[], config: { skills: unknown; plugins: unknown }): Finding[] {
  const expected = projectOpenCode(entries)
  const findings: Finding[] = []
  const context = { check: 'parity-opencode', channel: 'opencode' } as const

  for (const key of ['skills', 'plugins'] as const) {
    const actual = config[key] === undefined ? [] : config[key]
    if (!Array.isArray(actual) || actual.some(path => typeof path !== 'string')) {
      findings.push({ ...context, message: `поле ${key} в opencode.jsonc — не массив строк`, actual: json(actual) })
      continue
    }
    if (json(actual) !== json(expected[key])) {
      findings.push({ ...context, message: `массив ${key} не равен проекции реестра`, expected: json(expected[key]), actual: json(actual) })
    }
  }
  return findings
}
