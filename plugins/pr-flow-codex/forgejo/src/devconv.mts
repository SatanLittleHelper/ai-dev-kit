import { deepMerge, isObject } from '../../shared/merge-config.mts'

export type ConfigReader = (path: string) => string

export { isObject }

const FILES = ['.claude/dev-conventions.json', '.claude/dev-conventions.local.json']

export function readDevConventions(read: ConfigReader): Record<string, unknown> {
  return FILES.reduce<Record<string, unknown>>((merged, path) => {
    try {
      const parsed: unknown = JSON.parse(read(path))
      return isObject(parsed) ? deepMerge(merged, parsed) : merged
    } catch {
      return merged
    }
  }, {})
}
