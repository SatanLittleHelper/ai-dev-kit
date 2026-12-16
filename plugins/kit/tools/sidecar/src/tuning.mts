// Внутренние подстановки времени для тестов (не публичные флаги): по умолчанию действуют значения спеки.
const fromEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}

export const probeTimeoutMs = (): number => fromEnv('SIDECAR_TEST_PROBE_TIMEOUT_MS', 60_000)
export const cacheTtlMs = (): number => fromEnv('SIDECAR_TEST_CACHE_TTL_MS', 10 * 60_000)

export const activityIntervalMs = (): number => fromEnv('SIDECAR_TEST_ACTIVITY_INTERVAL_MS', 10_000)
// Длительность «минуты» при сравнении тишины с порогом `stallMin`.
export const stallMinuteMs = (): number => fromEnv('SIDECAR_TEST_STALL_MINUTE_MS', 60_000)
