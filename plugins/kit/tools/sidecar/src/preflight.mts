// Preflight: перед кругом проверяет, что модель профиля отвечает на минимальный запрос в режиме чтения.
// Решение «нужна ли проба» принимает адаптер (`Backend.streamsOutput`); успех кэшируется в рабочей копии.
// Остановка процесса пробы по таймауту — единственный сигнал, который шлёт этот модуль (делает раннер).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { BACKEND_IDS, getBackend, type BackendId } from './adapters/index.mts'
import { ensureGitignore, readJsonOrNull, SidecarError, writeJsonAtomic } from './common.mts'
import { runBackend } from './runner.mts'
import { cacheTtlMs, probeTimeoutMs } from './tuning.mts'

export const PROBE_PROMPT = 'Reply with the single word: ok'
const CACHE_DIR = '.sidecar'

export interface ProbeSubject { profile: string; agent: string; model: string | null; effort: string; extra: Record<string, unknown> }
export type PreflightOutcome = { skipped: true; reason: 'agent-not-opencode' } | { skipped: false; cached: boolean; elapsedMs: number }
export interface EnsureOptions {
  cwd: string
  subject: ProbeSubject
  /** Профиль закреплён в состоянии начатого прогона: меняет текст hint. */
  pinned: boolean
  ignoreCache?: boolean
  now?: () => number
  probeTimeoutMs?: number
  cacheTtlMs?: number
}

export const subjectOfState = (state: any): ProbeSubject => ({
  profile: state.profile ?? state.agent ?? 'codex',
  agent: state.agent ?? 'codex',
  model: state.model ?? null,
  effort: state.effort ?? 'medium',
  extra: state.adapter_extra ?? {},
})

const needsProbe = (agent: string): boolean => (BACKEND_IDS as readonly string[]).includes(agent) && getBackend(agent as BackendId).streamsOutput === true

export const cacheKey = (subject: ProbeSubject): string => JSON.stringify([subject.profile, subject.agent, subject.model])
export const cachePath = (cwd: string): string => join(cwd, CACHE_DIR, 'preflight-cache.json')

function readCache(cwd: string): Record<string, number> {
  const ok = readJsonOrNull(cachePath(cwd))?.ok
  return ok && typeof ok === 'object' ? ok : {}
}

// Одновременные пробы допустимы: побеждает последняя запись (rename атомарен).
function writeCache(cwd: string, key: string, at: number, ttl: number): void {
  const kept = Object.fromEntries(Object.entries(readCache(cwd)).filter(([, time]) => at - time <= ttl))
  const file = cachePath(cwd)
  mkdirSync(dirname(file), { recursive: true })
  ensureGitignore(cwd, `${CACHE_DIR}/`)
  writeJsonAtomic(file, { ok: { ...kept, [key]: at } })
}

function probeError(subject: ProbeSubject, reason: string, pinned: boolean): SidecarError {
  const hint = pinned
    ? 'профиль закреплён в состоянии прогона; чтобы сменить его, выполните `reset` и новый старт; перед этим проверьте `git status`'
    : 'повторите с `--profile codex` или проверьте хост модели'
  return new SidecarError(`профиль «${subject.profile}»${subject.agent === subject.profile ? '' : ` (${subject.agent})`} недоступен: ${reason}`, { exitCode: 2, hint })
}

async function probe(cwd: string, subject: ProbeSubject, pinned: boolean, timeoutMs: number): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'sidecar-probe-'))
  try {
    let text: string
    let stderr = ''
    try {
      const result = await runBackend({
        backendId: subject.agent as BackendId, cwd, timeoutMs, session: null, mode: 'read',
        model: subject.model, effort: subject.effort, extra: subject.extra, prompt: PROBE_PROMPT, onStderr: (chunk) => { stderr = (stderr + chunk).slice(-400) },
        paths: { prompt: join(dir, 'prompt.md'), report: join(dir, 'report.md'), stdout: join(dir, 'stdout.jsonl'), settings: join(dir, 'settings.json') },
      })
      text = result.text
    } catch (error) {
      const timedOut = error instanceof SidecarError && error.exitCode === 124
      // Путь «(check …)» из сообщения раннера указывает на временный каталог пробы, который удаляется: его не показываем,
      // а вместо него берём последнюю строку stderr агента.
      const message = (error as Error).message.replace(/ \(check .*\)$/, '')
      const lastLine = stderr.trim().split('\n').pop()
      throw probeError(subject, timedOut ? `нет ответа за ${timeoutMs / 1000} секунд` : [message, lastLine].filter(Boolean).join(': '), pinned)
    }
    if (!text.trim()) throw probeError(subject, 'пустой ответ', pinned)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function ensureReachable(o: EnsureOptions): Promise<PreflightOutcome> {
  if (!needsProbe(o.subject.agent)) return { skipped: true, reason: 'agent-not-opencode' }
  const now = o.now ?? Date.now
  const ttl = o.cacheTtlMs ?? cacheTtlMs()
  // Модель не разрешена: opencode выберет её из своей конфигурации, кэш скрыл бы её смену.
  const key = o.subject.model === null ? null : cacheKey(o.subject)
  if (key && !o.ignoreCache) {
    const at = readCache(o.cwd)[key]
    if (typeof at === 'number' && now() - at >= 0 && now() - at <= ttl) return { skipped: false, cached: true, elapsedMs: 0 }
  }
  const started = Date.now()
  await probe(o.cwd, o.subject, o.pinned, o.probeTimeoutMs ?? probeTimeoutMs())
  if (key) writeCache(o.cwd, key, now(), ttl)
  return { skipped: false, cached: false, elapsedMs: Date.now() - started }
}
