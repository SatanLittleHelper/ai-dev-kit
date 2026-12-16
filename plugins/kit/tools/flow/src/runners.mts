import { spawn, spawnSync } from 'node:child_process'
import { renameSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseSessionUsageReport } from '../../shared/usage-contract.mts'
import { plannotatorCommand, plannotatorReviewCommand } from './plannotator.mts'

export interface StartOptions {
  draft: string
  resultFile: string
  cwd: string
}

export interface ReviewOptions {
  draft: string
  type: 'design' | 'test-plan' | 'plan'
  max: number
  focus: string
  cwd: string
  agent?: string
}

export interface ReviewOutcome {
  iter: number
  max: number
  verdict: string
  converged: boolean
  blocking: number
  reportPath: string
  atCap: boolean
}

export interface ReviewHandoff {
  handoff: true
  agent: 'subagent'
  iter: number
  promptPath: string
  reportPath: string
}

// Фоновое ревью ещё идёт, а процесс sidecar молчит: инструкцию для агента формирует sidecar.
export interface ReviewPending {
  pending: true
  instruction: string
  // Время последних байтов процесса (lastOutputAt): по нему flow wait отличает новый период простоя от уже сообщённого.
  period?: number
}

export class ReviewUnavailable extends Error {}

// Профиль не выбран: сайдкар просит задать sidecar-блок конфига вместо того, чтобы молча подставить codex.
const NO_PROFILE_HINT = 'сайдкар-агент не настроен: задайте sidecar.profile или sidecar.review в .claude/dev-conventions.json (кит-дефолты: defaults/install-dev-conventions.sh)'

export interface Runners {
  plannotator: { start(options: StartOptions): void; startReview(options: { resultFile: string; cwd: string }): void }
  review: { run(options: ReviewOptions): ReviewOutcome | ReviewHandoff; start?(options: ReviewOptions): string | ReviewOutcome | ReviewHandoff; usage?(options: { draft: string; cwd: string }): unknown; sessionUsage?(options: { cwd: string; sessionLog: string; since?: string; until?: string }): { main?: unknown } | null; wait?(options: { draft: string; cwd: string; id: string; timeoutMs: number }): ReviewOutcome | ReviewHandoff | ReviewPending | null; reset(options: { draft: string; cwd: string }): void; finish(options: { draft: string; cwd: string; reason: 'converged' | 'cap-hit' }): void }
}

const SIDECAR = fileURLToPath(new URL('../../sidecar/cli/main.mts', import.meta.url))

const shellArg = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'"

export function recordIterationCommand(root: string, draft: string): string {
  return `(cd ${shellArg(root)} && node ${shellArg(SIDECAR)} review record-iteration ${shellArg(draft)} --note='опишите решения по замечаниям')`
}

function sidecar(cwd: string, args: string[]): string {
  const run = spawnSync(process.execPath, [SIDECAR, ...args], { cwd, encoding: 'utf8' })
  if (run.error || run.status !== 0) throw new ReviewUnavailable((run.error?.message ?? run.stderr.trim()) || `код выхода ${run.status}`)
  return run.stdout
}

const WATCHER = `
const { spawnSync } = require('node:child_process')
const { existsSync, renameSync, writeFileSync } = require('node:fs')
const [mode, resultFile, command, ...args] = process.argv.slice(1)
const run = spawnSync(command, args, { stdio: ['ignore', mode === 'stdout' ? 'pipe' : 'ignore', 'pipe'], encoding: 'utf8' })
if (mode === 'stdout' && run.status === 0 && run.stdout) {
  const temporary = resultFile + '.tmp'
  writeFileSync(temporary, run.stdout)
  renameSync(temporary, resultFile)
}
if (!existsSync(resultFile)) {
  const temporary = resultFile + '.tmp'
  const error = run.error?.message || run.stderr?.trim() || 'код ' + (run.signal || run.status)
  writeFileSync(temporary, JSON.stringify({ error: command + ' завершился без результата: ' + error }))
  renameSync(temporary, resultFile)
}
`

function publishLaunchError(resultFile: string, error: Error): void {
  const temporary = `${resultFile}.tmp`
  writeFileSync(temporary, JSON.stringify({ error: error.message }))
  renameSync(temporary, resultFile)
}

export const defaultRunners: Runners = {
  plannotator: {
    start({ draft, resultFile, cwd }) {
      const { command, args, env } = plannotatorCommand(draft, resultFile)
      // Отдельный процесс-наблюдатель переживает `flow submit`: он запускает plannotator и, если результата нет, записывает причину.
      const watcher = spawn(process.execPath, ['-e', WATCHER, 'file', resultFile, command, ...args], { cwd, env: { ...process.env, ...env }, detached: true, stdio: 'ignore' })
      watcher.on('error', error => publishLaunchError(resultFile, error))
      watcher.unref()
    },

    startReview({ resultFile, cwd }) {
      const { command, args, env } = plannotatorReviewCommand()
      const watcher = spawn(process.execPath, ['-e', WATCHER, 'stdout', resultFile, command, ...args], { cwd, env: { ...process.env, ...env }, detached: true, stdio: 'ignore' })
      watcher.on('error', error => publishLaunchError(resultFile, error))
      watcher.unref()
    },
  },
  review: {
    run({ draft, type, max, focus, cwd }) {
      const raw = sidecar(cwd, ['review', 'next', draft, `--type=${type}`, `--max=${max}`, `--focus=${focus}`])
      return parseReviewOutcome(raw)
    },
    start({ draft, type, max, focus, cwd, agent }) {
      const raw = sidecar(cwd, ['review', 'next', draft, '--background', `--type=${type}`, `--max=${max}`, `--focus=${focus}`, ...(agent ? [`--agent=${agent}`] : [])])
      let id: unknown
      try {
        id = JSON.parse(raw)?.id
      } catch {}
      // Без идентификатора задачи это синхронный ответ: задание субагенту, готовый вердикт или ошибка.
      return typeof id === 'string' ? id : parseReviewOutcome(raw)
    },
    wait({ draft, cwd, id, timeoutMs }) {
      return parseWaitOutcome(sidecar(cwd, ['review', 'wait', draft, `--id=${id}`, `--timeout=${timeoutMs / 60_000}`]))
    },
    usage({ draft, cwd }) {
      return JSON.parse(sidecar(cwd, ['review', 'usage', draft]))
    },
    sessionUsage({ cwd, sessionLog, since, until }) {
      const raw = sidecar(cwd, ['review', 'session-usage', `--session-log=${sessionLog}`, ...(since ? [`--since=${since}`] : []), ...(until ? [`--until=${until}`] : [])])
      return { main: parseSessionUsageReport(raw) }
    },
    reset({ draft, cwd }) {
      sidecar(cwd, ['review', 'reset', draft])
    },
    finish({ draft, cwd, reason }) {
      sidecar(cwd, ['review', 'finish', draft, `--reason=${reason}`])
    },
  },
}

function parseReviewOutcome(raw: string): ReviewOutcome | ReviewHandoff {
  let out: any
  try {
    out = JSON.parse(raw)
  } catch {
    throw new ReviewUnavailable('сайдкар вернул некорректный результат итерации.')
  }
  // Профиль не выбран: сайдкар просит задать sidecar-блок конфига вместо того, чтобы молча подставить codex.
  if (out?.needs_choice) {
    throw new ReviewUnavailable(NO_PROFILE_HINT)
  }
  if (out?.handoff === true) {
    if (typeof out.prompt_path !== 'string' || typeof out.report_path !== 'string' || !Number.isInteger(out.iter)) {
      throw new ReviewUnavailable('сайдкар вернул некорректное задание субагенту.')
    }
    return { handoff: true, agent: 'subagent', iter: out.iter, promptPath: out.prompt_path, reportPath: out.report_path }
  }
  // сайдкар уже повторил запрос с напоминанием; verdict == null значит, что ревьюер так и не выдал отчёт с вердиктом.
  if (out?.verdict === null) {
    throw new ReviewUnavailable(`ревьюер не выдал вердикт за итерацию ${out.iter} даже после автоповторов (auto_retries=${out.auto_retries ?? '?'}); отчёт: ${out.report_path}. Смените агента или профиль (sidecar.review).`)
  }
  try {
    if (!Number.isInteger(out?.iter) || !Number.isInteger(out.max) || typeof out.verdict !== 'string' || typeof out.converged !== 'boolean' || !Number.isInteger(out.blocking_count) || typeof out.report_path !== 'string' || typeof out.at_cap !== 'boolean') {
      throw new Error('неполный ответ')
    }
    return { iter: out.iter, max: out.max, verdict: out.verdict, converged: out.converged, blocking: out.blocking_count, reportPath: out.report_path, atCap: out.at_cap }
  } catch {
    throw new ReviewUnavailable('сайдкар вернул некорректный результат итерации.')
  }
}

export function parseWaitOutcome(raw: string): ReviewOutcome | ReviewHandoff | ReviewPending | null {
  const out = JSON.parse(raw)
  if (out.result !== 'pending') return parseReviewOutcome(raw)
  if (!out.stall || typeof out.instruction !== 'string') return null

  return { pending: true, instruction: out.instruction, ...(Number.isFinite(out.stall.lastOutputAt) ? { period: out.stall.lastOutputAt } : {}) }
}
