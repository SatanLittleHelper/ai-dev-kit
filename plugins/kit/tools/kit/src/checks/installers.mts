import type { Finding, RegistryEntry } from '../types.mts'
import { json, nameOf } from '../types.mts'
import { projectBasePlugins, projectDependencies } from '../project.mts'

// Ищем операции по всей строке, включая команды после ; и &&.
const WRITE_RE = /\bBASE_PLUGINS(\[[^\]\n]*\])?([+:!]?=)/g
// Поддерживаемые объявления — однострочные, с началом строки или с одним из префиксов объявления с опциональным флагом (план, Task 6).
const DECLARE_PREFIX_RE = /^(?:export|local|declare|readonly)(?:[ \t]+-[A-Za-z]+)?[ \t]+$/
const ONE_LINE_ARRAY = /^\(([^)\n]*)\)[ \t]*$/
const BASE_TOKEN_RE = /^[A-Za-z0-9._-]+$/

export function parseBasePlugins(text: string): { plugins: string[] } | { error: string } {
  const lists: string[][] = []
  for (const [index, rawLine] of text.split('\n').entries()) {
    const line = rawLine.trim()
    if (line.startsWith('#')) continue

    for (const write of line.matchAll(WRITE_RE)) {
      const at = `setup.sh: строка ${index + 1}`
      const [, subscript, operation] = write
      if (subscript !== undefined) return { error: `${at}: индексная запись в BASE_PLUGINS не поддерживается` }
      if (operation !== '=') return { error: `${at}: операция «BASE_PLUGINS${operation}» вне поддерживаемой формы` }

      const rest = line.slice(write.index + write[0].length)
      const declared = write.index === 0 || DECLARE_PREFIX_RE.test(line.slice(0, write.index))
      const array = declared ? ONE_LINE_ARRAY.exec(rest) : null
      if (!array) return { error: `${at}: присваивание BASE_PLUGINS не в поддерживаемой однострочной форме` }

      const tokens = array[1].trim().split(/\s+/).filter(Boolean)
      if (tokens.some(token => !BASE_TOKEN_RE.test(token))) {
        return { error: `${at}: токен в присваивании BASE_PLUGINS вне поддерживаемой формы` }
      }
      lists.push(tokens)
    }
  }

  if (lists.length === 0) return { error: 'setup.sh: не найдено присваивание BASE_PLUGINS=(…)' }
  if (lists.length > 1) return { error: `setup.sh: неоднозначно — ${lists.length} присваивания BASE_PLUGINS` }
  return { plugins: lists[0] }
}

const counts = (names: string[]): Map<string, number> => {
  const m = new Map<string, number>()
  for (const n of names) m.set(n, (m.get(n) ?? 0) + 1)
  return m
}

export function checkSetup(entries: RegistryEntry[], basePlugins: string[], setupText: string): Finding[] {
  const expected = projectBasePlugins(entries)
  const byName = counts(basePlugins)
  const out: Finding[] = []
  for (const name of expected) {
    const c = byName.get(name) ?? 0
    if (c === 0) out.push({ check: 'parity-setup', message: `компонент «${name}» проецируется в базовую установку, но отсутствует в BASE_PLUGINS`, expected: name })
    else if (c > 1) out.push({ check: 'parity-setup', message: `компонент «${name}» дублируется в BASE_PLUGINS (${c} шт.)`, actual: name })
  }
  const expSet = new Set(expected)
  for (const name of [...new Set(basePlugins)]) if (!expSet.has(name)) out.push({ check: 'parity-setup', message: `BASE_PLUGINS содержит «${name}», который не выводится из реестра как базовый`, actual: name })
  // C2: установка после подключения submodule делегируется kit CLI — гейт требует вызова.
  if (!/\bmain\.mts\b[^\n]*\binstall\b/.test(setupText)) out.push({ check: 'parity-setup', message: 'setup.sh: не найден вызов `kit install` (`main.mts … install`)' })
  return out
}

export function checkDependencies(entries: RegistryEntry[], doc: unknown[]): Finding[] {
  const expected = projectDependencies(entries)
  const list = doc as Array<Record<string, unknown>>
  const byPlugin = new Map<string, Array<Record<string, unknown>>>()
  const out: Finding[] = []
  list.forEach((a, i) => {
    const k = a.plugin
    if (typeof k !== 'string') { out.push({ check: 'parity-dependencies', message: `запись №${i + 1}: поле plugin — не строка`, actual: json(k) }); return } // ключ сверки — строка; не сопоставляется по имени
    const g = byPlugin.get(k); if (g) g.push(a); else byPlugin.set(k, [a])
  })
  for (const exp of expected) {
    const group = byPlugin.get(exp.plugin) ?? []
    if (group.length === 0) { out.push({ check: 'parity-dependencies', message: `инструмент «${exp.plugin}» отсутствует в dependencies/plugins.json`, expected: exp.plugin }); continue }
    if (group.length > 1) out.push({ check: 'parity-dependencies', message: `запись «${exp.plugin}» дублируется в dependencies/plugins.json (${group.length} шт.)`, actual: exp.plugin })
    const act = group[0]
    for (const field of ['marketplace', 'repo'] as const)
      if (act[field] !== exp[field]) out.push({ check: 'parity-dependencies', message: `инструмент «${exp.plugin}»: поле ${field} расходится`, expected: exp[field], actual: nameOf(act[field]) }) // строка — как есть (assert-ы U49/U50 сверяют точное значение), иное — json
  }
  const expSet = new Set(expected.map(e => e.plugin))
  for (const name of byPlugin.keys()) if (!expSet.has(name)) out.push({ check: 'parity-dependencies', message: `лишняя запись «${name}» в dependencies/plugins.json`, actual: name })
  return out
}
