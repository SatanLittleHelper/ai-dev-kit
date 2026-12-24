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

// Сколько апрувов нужно PR для «готов к слиянию». Неверное значение — ошибка: молчаливая единица ослабила бы порог.
export function readRequiredApprovals(read: ConfigReader): number {
  const review = readDevConventions(read).review
  const value = isObject(review) ? review.requiredApprovals : undefined
  if (value === undefined) return 1
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new Error(`review.requiredApprovals в dev-conventions: нужно целое число от 1, получено ${JSON.stringify(value)}`)
  return value
}

export function isWorklogOn(read: ConfigReader): boolean {
  const jira = readDevConventions(read).jira
  return isObject(jira) && jira.enabled !== false && isObject(jira.worklog) && jira.worklog.enabled === true
}
