import { isObject } from '../devconv.mts'

export type Category = 'tests' | 'docs' | 'roadmap' | 'lockfiles' | 'generated'
export type Rules = Partial<Record<Category, string[]>>

// Порядок = приоритет: более конкретная категория раньше (roadmap до docs).
export const CATEGORY_ORDER: readonly Category[] = ['roadmap', 'tests', 'lockfiles', 'generated', 'docs']
export const DEFAULT_CONTEXT = 15

const REGEXP_SPECIAL = /[.+^${}()|[\]\\]/g

export function globToRegExp(glob: string): RegExp {
  let source = ''
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]
    if (char === '*' && glob[index + 1] === '*') {
      if (glob[index + 2] === '/') {
        source += '(?:.*/)?'
        index += 2
      } else {
        source += '.*'
        index += 1
      }
    } else if (char === '*') source += '[^/]*'
    else if (char === '?') source += '[^/]'
    else source += char.replace(REGEXP_SPECIAL, '\\$&')
  }
  return new RegExp(`^${source}$`)
}

// Категории вне `rules` не скрываются: правило категории есть только у скрытых.
export function classify(path: string, rules: Rules): Category | null {
  return CATEGORY_ORDER.find(category => (rules[category] ?? []).some(glob => globToRegExp(glob).test(path))) ?? null
}

export interface ReviewSettings {
  rules: Rules
  context: number
}

// `review.hide.<категория>`: массив глобов — категория скрыта; `false` или отсутствие ключа — показывается.
export function settingsFrom(config: Record<string, unknown>): ReviewSettings {
  const review = isObject(config.review) ? config.review : {}
  const hide = isObject(review.hide) ? review.hide : {}
  const rules: Rules = {}
  for (const category of CATEGORY_ORDER) {
    const globs = hide[category]
    if (Array.isArray(globs) && globs.every(glob => typeof glob === 'string')) rules[category] = globs as string[]
  }
  const context = typeof review.context === 'number' && Number.isInteger(review.context) && review.context > 0 ? review.context : DEFAULT_CONTEXT
  return { rules, context }
}
