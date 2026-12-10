export type ConfigReader = (path: string) => string

const FILES = ['.claude/dev-conventions.json', '.claude/dev-conventions.local.json']

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function mergeInto(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...base }
  for (const [key, value] of Object.entries(over)) {
    const current = merged[key]
    merged[key] = isObject(value) && isObject(current) ? mergeInto(current, value) : value
  }
  return merged
}

// Общий конфиг проекта и личный `.local.json`: личный побеждает по ключам рекурсивно; нечитаемый файл пропускается.
export function readDevConventions(read: ConfigReader): Record<string, unknown> {
  return FILES.reduce<Record<string, unknown>>((merged, path) => {
    try {
      const parsed: unknown = JSON.parse(read(path))
      return isObject(parsed) ? mergeInto(merged, parsed) : merged
    } catch {
      return merged
    }
  }, {})
}
