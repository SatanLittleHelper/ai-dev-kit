// Backend-agnostic runner сайдкара: spawn CLI-агента (codex/claude/opencode),
// стрим-парсинг stdout (session/usage), дедлайн SIGTERM→SIGKILL, хвост stderr,
// usage-лог и классификация ошибок в SidecarError с hint.
// Обобщает runCodex (skills/doc-review/scripts/doc-review.mjs:384-490) и
// runCheckpoint (skills/codex-implement/scripts/codex-implement.mjs:305-394);
// тексты/формат token-usage.jsonl сохранены.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { appendFileSync, createWriteStream, existsSync, unlinkSync } from 'node:fs'
import { SidecarError } from './common.mts'
import type { BackendId, AdapterRun, AdapterPaths, UsageCounts } from './adapters/index.mts'
import { binPath, getBackend } from './adapters/index.mts'

export interface RunBackendInput {
  backendId: BackendId
  cwd: string
  timeoutMs: number
  session: string | null
  mode: 'read' | 'write'
  model: string | null
  effort: string
  extra: Record<string, unknown>
  paths: AdapterPaths
  prompt: string
  jobId?: string
  usageFile?: string
  iteration?: number
}

export interface RunBackendResult {
  reportPath: string
  session: string | null
  text: string
}

export async function runBackend(o: RunBackendInput): Promise<RunBackendResult> {
  const backend = getBackend(o.backendId)

  // До spawn: если бинарь не найден — сразу ошибка с hint установки, БЕЗ запуска процесса.
  const bin = binPath(o.backendId)
  if (!bin) {
    throw new SidecarError(`sidecar agent «${o.backendId}»: бинарь не найден`, { hint: backend.installHint })
  }

  const run: AdapterRun = {
    prompt: o.prompt,
    session: o.session,
    mode: o.mode,
    model: o.model,
    effort: o.effort,
    cwd: o.cwd,
    paths: o.paths,
    extra: o.extra,
  }
  const argv = backend.runSpec(run)

  // readline-лог в paths.stdout — файл предварительно удалить (устаревшие строки прошлого запуска).
  if (existsSync(o.paths.stdout)) {
    try { unlinkSync(o.paths.stdout) } catch {}
  }
  const outStream = createWriteStream(o.paths.stdout)

  const counts: UsageCounts = { calls: 0, input: 0, cachedInput: 0, output: 0 }
  let capturedSessionId: string | null = o.session ?? null
  let exitCode: number | null = null
  let timedOut = false
  let tail = ''

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(bin, argv, { cwd: o.cwd, stdio: ['ignore', 'pipe', 'pipe'] })

    let killTimer: ReturnType<typeof setTimeout> | undefined
    const timeout = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGTERM') } catch {}
      killTimer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 5000)
    }, o.timeoutMs)

    const rl = createInterface({ input: child.stdout })
    rl.on('line', (line) => {
      outStream.write(`${line}\n`)
      tail = (tail + line + '\n').slice(-4000)
      const usage = backend.usage(line)
      if (usage) {
        counts.calls++
        counts.input += usage.input
        counts.cachedInput += usage.cachedInput
        counts.output += usage.output
      }
      if (!capturedSessionId) {
        const id = backend.session(line)
        if (id) capturedSessionId = id
      }
    })

    child.stderr.on('data', (chunk) => {
      process.stderr.write(chunk)
      tail = (tail + chunk.toString()).slice(-4000)
    })

    child.on('error', (err) => {
      clearTimeout(timeout)
      if (killTimer) clearTimeout(killTimer)
      outStream.end()
      // Ошибки runner-а наружу — только SidecarError (spawn может упасть с ENOENT гонкой).
      const e = new SidecarError(`sidecar «${o.backendId}»: не удалось запустить процесс: ${(err as Error).message}`, { exitCode: 1, hint: backend.installHint })
      e.capturedSessionId = capturedSessionId
      e.stdoutPath = o.paths.stdout
      rejectPromise(e)
    })
    // 'close' (а не 'exit'): гарантирует, что stdout/stderr потоки дозаписаны и
    // readline успел выдать 'line' по буферу — иначе захват session гонит с киллом по дедлайну.
    child.on('close', (code) => {
      clearTimeout(timeout)
      if (killTimer) clearTimeout(killTimer)
      outStream.end()
      exitCode = code
      resolvePromise()
    })
  })

  // usage-лог: append только когда были зафиксированы turn/step с токенами.
  if (counts.calls && o.usageFile) {
    appendFileSync(o.usageFile, `${JSON.stringify({
      id: o.jobId,
      backend: o.backendId,
      model: o.model,
      session: capturedSessionId,
      iteration: o.iteration,
      ...counts,
      uncachedInput: counts.input - counts.cachedInput,
    })}\n`)
  }

  if (timedOut) {
    const err = new SidecarError(`sidecar «${o.backendId}» timed out after ${Math.round(o.timeoutMs / 1000)}s (override with --timeout=<minutes>)`, { exitCode: 124 })
    err.capturedSessionId = capturedSessionId
    err.stdoutPath = o.paths.stdout
    throw err
  }

  if (exitCode !== 0) {
    const err = new SidecarError(`sidecar «${o.backendId}» exited with code ${exitCode} (check ${o.paths.stdout})`, { exitCode: exitCode || 1, hint: backend.authHint(tail) ?? backend.loginHint })
    err.capturedSessionId = capturedSessionId
    err.stdoutPath = o.paths.stdout
    throw err
  }

  // Нормальный выход — адаптер разбирает stdout/report и может сам бросить классифицированную ошибку.
  let fin: { text: string; session: string | null }
  try {
    fin = backend.finalize(run, capturedSessionId)
  } catch (err) {
    const e = err instanceof SidecarError ? err : new SidecarError(String((err as Error).message ?? err))
    if (e.capturedSessionId === undefined) e.capturedSessionId = capturedSessionId
    if (!e.stdoutPath) e.stdoutPath = o.paths.stdout
    throw e
  }

  return { reportPath: o.paths.report, session: fin.session, text: fin.text }
}
