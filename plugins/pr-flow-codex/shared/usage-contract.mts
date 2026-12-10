// Формат session-usage для границы sidecar→flow: типы TS через spawn не перетекают, вывод проверяется guard'ом —
// рассогласование версий становится читаемой ошибкой команды, а не молчаливым null.
import { isObject } from './merge-config.mts'

export interface UsageTotals { calls: number; input: number; cachedInput: number; output: number; uncachedInput: number }

export interface SessionUsageReport { totals: UsageTotals; accountLimit: { first: unknown; last: unknown } | null }

const TOTAL_KEYS = ['calls', 'input', 'cachedInput', 'output', 'uncachedInput'] as const

export function isUsageTotals(value: unknown): value is UsageTotals {
  return isObject(value) && TOTAL_KEYS.every(key => typeof value[key] === 'number' && Number.isFinite(value[key]))
}

export function isSessionUsageReport(value: unknown): value is SessionUsageReport {
  if (!isObject(value) || !isUsageTotals(value.totals)) return false
  const limit = value.accountLimit
  return limit === null || (isObject(limit) && 'first' in limit && 'last' in limit)
}

export function parseSessionUsageReport(raw: string): SessionUsageReport {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`sidecar review session-usage: вывод не JSON: ${raw.slice(0, 200).trim()}`)
  }
  if (!isSessionUsageReport(parsed)) throw new Error('sidecar review session-usage: неожиданный формат вывода — версии flow и sidecar рассогласованы (ожидались { totals, accountLimit })')
  return parsed
}
