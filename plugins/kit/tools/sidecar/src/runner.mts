// Backend-agnostic runner сайдкара: spawn CLI-агента (codex/claude/opencode),
// стрим-парсинг stdout (session/usage), дедлайн SIGTERM→SIGKILL, хвост stderr,
// usage-лог и классификация ошибок в SidecarError с hint.
// Формат и тексты token-usage.jsonl — дословный контракт, не менять.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { appendFileSync, createWriteStream, existsSync, readFileSync, unlinkSync } from 'node:fs'
import { SidecarError, writeJsonAtomic } from './common.mts'
import type { BackendId, AdapterRun, AdapterPaths, UsageCounts } from './adapters/index.mts'
import { binPath, getBackend } from './adapters/index.mts'
import { activityIntervalMs } from './tuning.mts'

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
  /** Если задан, stderr процесса уходит в приёмник, а не в stderr вызывающего (проба берёт из него причину сбоя). */
  onStderr?: (chunk: string) => void
  /** Файл активности: раз в интервал раннер пишет время последних байтов stdout. Только для агентов с `streamsOutput`. */
  activity?: { file: string; stallMin: number }
}

export interface RunBackendResult {
  reportPath: string
  session: string | null
  text: string
}

// Публичный вход: наружу — только SidecarError. Setup-путь до/вокруг spawn
// (runSpec с записью settings, createWriteStream, unlink, createInterface, appendFileSync usage)
// может бросить сырой ErrnoException — оборачиваем в SidecarError здесь.
export async function runBackend(o: RunBackendInput): Promise<RunBackendResult> {
  try {
    return await runBackendCore(o)
  } catch (err) {
    if (err instanceof SidecarError) throw err
    const e = new SidecarError(
      `sidecar «${o.backendId}»: ${(err as Error)?.message ?? String(err)}`,
      { exitCode: 1 },
    )
    if (o.paths?.stdout) e.stdoutPath = o.paths.stdout
    throw e
  }
}

async function runBackendCore(o: RunBackendInput): Promise<RunBackendResult> {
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
  const activity = o.activity && backend.streamsOutput ? o.activity : null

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

  // 'close' даёт гарантию, что stdout/stderr потоки дозаписаны и readline успел выдать 'line'
  // по буферу, но внук, удерживающий stdio, может откладывать его вечно — поэтому гонка
  // 'exit' + короткий grace-таймер (300 мс); проигравший довольствуется уже принятыми строками.
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(bin, argv, { cwd: o.cwd, env: { ...process.env, AI_DEV_KIT_SIDECAR: '1', ...backend.env?.(run) }, stdio: ['ignore', 'pipe', 'pipe'] })

    // Активность: считаются любые байты stdout (в том числе незавершённая строка); stderr прогрессом не считается.
    let lastOutputAt = Date.now()
    const writeActivity = () => {
      if (!activity) return
      try { writeJsonAtomic(activity.file, { lastOutputAt, stallMin: activity.stallMin, pid: process.pid, agentPid: child.pid ?? null }) } catch {}
    }
    const activityTimer = activity ? setInterval(writeActivity, activityIntervalMs()) : undefined
    activityTimer?.unref()
    writeActivity()
    child.stdout.on('data', () => { lastOutputAt = Date.now() })

    let killTimer: ReturnType<typeof setTimeout> | undefined
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    const clearTimers = () => {
      clearTimeout(timeout)
      if (killTimer) clearTimeout(killTimer)
      if (graceTimer) clearTimeout(graceTimer)
      if (activityTimer && activity) {
        clearInterval(activityTimer)
        try { unlinkSync(activity.file) } catch {}
      }
    }
    const timeout = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGTERM') } catch {}
      killTimer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 5000)
    }, o.timeoutMs)

    const rl = createInterface({ input: child.stdout })
    rl.on('line', (line) => {
      outStream.write(`${line}\n`)
      const usage = backend.usage(line)
      if (usage) {
        counts.calls += usage.calls
        counts.input += usage.input
        counts.cachedInput += usage.cachedInput
        counts.output += usage.output
      }
      if (!capturedSessionId) {
        const id = backend.session(line)
        if (id) capturedSessionId = id
      }
    })

    // stderr — только в хвост для classify; stdout пишется в paths.stdout и служит вторым
    // источником классификации (у claude статус 429/limit живёт в result-JSON на stdout).
    child.stderr.on('data', (chunk) => {
      if (o.onStderr) o.onStderr(chunk.toString())
      else process.stderr.write(chunk)
      tail = (tail + chunk.toString()).slice(-4000)
    })

    let settled = false
    const settle = () => {
      if (settled) return
      settled = true
      clearTimers()
      rl.close()
      // Резолв только после реальной дозаписи write-stream на диск: claude/opencode finalize
      // синхронно читают paths.stdout целиком и иначе теряют последнюю JSON-строку.
      outStream.end((err?: Error | null) => {
        if (err) {
          rejectPromise(new SidecarError(`sidecar «${o.backendId}»: не удалось дописать ${o.paths.stdout}: ${err.message}`, { exitCode: 1, hint: backend.loginHint }))
          return
        }
        resolvePromise()
      })
    }

    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimers()
      outStream.end()
      // Ошибки runner-а наружу — только SidecarError (spawn может упасть с ENOENT гонкой).
      const e = new SidecarError(`sidecar «${o.backendId}»: не удалось запустить процесс: ${(err as Error).message}`, { exitCode: 1, hint: backend.installHint })
      e.capturedSessionId = capturedSessionId
      e.stdoutPath = o.paths.stdout
      rejectPromise(e)
    })
    // Процесс завершился — снимаем дедлайн (иначе поздний 'close' мог бы словить ложный timedOut)
    // и запускаем grace-таймер на случай 'close', который не придёт никогда.
    child.on('exit', (code) => {
      if (exitCode === null) exitCode = code
      clearTimers()
      graceTimer = setTimeout(settle, 300)
    })
    child.on('close', (code) => {
      exitCode = code
      settle()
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
    // classify: сначала хвост stderr, затем stdout как второй источник (result-JSON с 429/limit),
    // loginHint — общий fallback. Семантика authHint не изменена — изменён только вход.
    const hint = backend.authHint(tail) ?? backend.authHint(readStdoutTail(o.paths.stdout)) ?? backend.loginHint
    const err = new SidecarError(`sidecar «${o.backendId}» exited with code ${exitCode} (check ${o.paths.stdout})`, { exitCode: exitCode || 1, hint })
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
    // Адаптер не поставил hint (например claude is_error при exit=0) — добавляем из второго
    // источника классификации, stdout-лога; authHint при этом вызывается на тех же входах-выходах.
    if (!e.hint) e.hint = backend.authHint(readStdoutTail(o.paths.stdout)) ?? undefined
    throw e
  }

  return { reportPath: o.paths.report, session: fin.session, text: fin.text }
}

// Хвост stdout-лога для классификации (файл мог не создаться/не прочитаться — пустой вход без hint).
function readStdoutTail(path: string): string {
  try { return readFileSync(path, 'utf8').slice(-4000) } catch { return '' }
}
