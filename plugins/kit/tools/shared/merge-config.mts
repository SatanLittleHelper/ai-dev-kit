// Единый deep-merge dev-conventions: overlay побеждает base по ключам (рекурсивно для объектов), массивы и скаляры заменяются.
export type ConfigObject = Record<string, unknown>

export const isObject = (value: unknown): value is ConfigObject => value !== null && typeof value === 'object' && !Array.isArray(value)

export function deepMerge(base: ConfigObject, over: ConfigObject): ConfigObject {
  const out: ConfigObject = { ...base }
  for (const [key, value] of Object.entries(over)) {
    out[key] = isObject(value) && isObject(out[key]) ? deepMerge(out[key] as ConfigObject, value) : value
  }
  return out
}
