export type Blocks = { imports: string[]; rules: string[] }
export type Edited = { text: string } | { manual: string }

// `export default [`, а также вызов с конфигами первым аргументом: `export default tseslint.config(`, `defineConfig([`.
// Скобка может стоять и не в конце строки (compact-форма `export default [...config];`): тогда блок раскрывает её.
export const ESLINT_OPENER = /^export default (?:\[|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\()\[?[ \t]*(?:\r?\n|(?=\S))/m
export const PRETTIER_OPENER = /^export default \{[ \t]*\r?\n/m

const IMPORTS = ['// ai-dev-kit:imports:start', '// ai-dev-kit:imports:end'] as const
const RULES = ['// ai-dev-kit:rules:start', '// ai-dev-kit:rules:end'] as const

// Один раз вставленные маркеры возвращают автоподключение: дальше шаг сам заменяет их содержимое.
const MANUAL_HINT = 'Вставьте пустые маркеры, дальше шаг наполнит их сам: '
  + `\`${IMPORTS[0]}\` и \`${IMPORTS[1]}\` — в начало файла, \`${RULES[0]}\` и \`${RULES[1]}\` — первыми элементами конфига`

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Первая строка идёт без отступа: перед ней уже стоит отступ исходного текста.
const render = ([start, end]: readonly [string, string], body: string[], indent: string) =>
  [start, ...body.map(line => indent + line), indent + end].join('\n')

function find(text: string, [start, end]: readonly [string, string]): RegExpExecArray | 'absent' | 'broken' {
  const starts = text.split(start).length - 1
  const ends = text.split(end).length - 1
  if (!starts && !ends) return 'absent'
  if (starts !== 1 || ends !== 1 || text.indexOf(start) > text.indexOf(end)) return 'broken'
  return new RegExp(`${escape(start)}[\\s\\S]*?${escape(end)}`).exec(text) ?? 'broken'
}

export function applyBlocks(text: string, blocks: Blocks, opener: RegExp): Edited {
  const imports = render(IMPORTS, blocks.imports, '')
  const rules = render(RULES, blocks.rules, '  ')
  const foundImports = find(text, IMPORTS)
  const foundRules = find(text, RULES)
  const broken = foundImports === 'broken' || foundRules === 'broken' || (foundImports === 'absent') !== (foundRules === 'absent')
  if (broken) return { manual: 'маркеры ai-dev-kit повреждены или неполны: исправьте их или удалите оба блока' }
  if (foundImports !== 'absent' && foundRules !== 'absent') {
    return { text: text.replace(foundImports[0], () => imports).replace(foundRules[0], () => rules) }
  }
  const match = opener.exec(text)
  if (!match) return { manual: `не найдено начало \`export default\` в стандартной форме (массив или вызов с массивом). ${MANUAL_HINT}` }
  const at = match.index + match[0].length
  if (/\n$/.test(match[0])) return { text: `${imports}\n\n${text.slice(0, at)}  ${rules}\n${text.slice(at)}` }
  // compact-форма: скобка закрыла строку с содержимым — переносим содержимое ниже блока
  return { text: `${imports}\n\n${text.slice(0, at)}\n  ${rules}\n  ${text.slice(at)}` }
}
