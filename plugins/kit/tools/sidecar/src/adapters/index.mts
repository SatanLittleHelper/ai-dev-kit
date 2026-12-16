// Реестр backend-адаптеров сайдкара. Адаптеры инкапсулируют различия CLI трёх агентов
// (codex/claude/opencode): argv, форматы вывода, session-id, usage, ошибки. Всё остальное
// (spawn, lock, deadline, state) — backend-agnostic в runner.
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { codex } from './codex.mts'
import { claude } from './claude.mts'
import { opencode } from './opencode.mts'

export const BACKEND_IDS = ['codex', 'claude', 'opencode'] as const
export type BackendId = (typeof BACKEND_IDS)[number]

export interface AdapterPaths { prompt: string; report: string; stdout: string; settings: string }
export interface AdapterRun { prompt: string; session: string | null; mode: 'read' | 'write'; model: string | null; effort: string; cwd: string; paths: AdapterPaths; extra: Record<string, unknown> }
export interface UsageCounts { calls: number; input: number; cachedInput: number; output: number }
export interface FinalizeResult { text: string; session: string | null; errorHint?: string }

export interface Backend {
  id: BackendId
  bin: string
  installHint: string
  loginHint: string
  runSpec(o: AdapterRun): string[]
  /** Доп. переменные окружения процесса (например, права на запись у opencode передаются через конфиг). */
  env?(o: AdapterRun): Record<string, string>
  session(line: string): string | null
  usage(line: string): UsageCounts | null
  finalize(o: AdapterRun, capturedSession: string | null): FinalizeResult
  transient?(text: string): boolean
  /** Вывод идёт потоком событий: молчание stdout что-то значит (сообщение о простое), а перед кругом выполняется проба доступности модели. */
  streamsOutput?: boolean
  authHint(text: string): string | null
  /** codex-only: provider/contextWindow/modelProvider/codexProfile → overrides[], валидация envKey; возвращает {...fields, overrides, modelProvider, codexProfile} */
  prepare?(fields: Record<string, unknown>, profileName: string): Record<string, unknown>
}

const byId: Record<BackendId, Backend> = { codex, claude, opencode }
export const getBackend = (id: BackendId): Backend => byId[id]

export function binPath(id: BackendId): string | null {
  const b = getBackend(id)
  const override = process.env[`SIDECAR_BIN_${id.toUpperCase()}`]
  if (override !== undefined) return existsSync(override) ? override : null
  const found = spawnSync('/bin/sh', ['-c', `command -v ${b.bin}`], { encoding: 'utf8' })
  const path = found.status === 0 ? found.stdout.trim() : ''
  return path && existsSync(path) ? path : null
}
export const backendAvailable = (id: BackendId): boolean => binPath(id) !== null
