// Фоновый раннер review-петли. Spawn-argv несёт групповой префикс 'review': единый вход
// `cli/main.mts`/`cli.mts` маршрутизирует подкоманды через группу.
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { SessionUsageReport } from '../../../shared/usage-contract.mts'
import { fileSha256, pidIsAlive } from '../common.mts'
import { readStall } from '../stall.mts'

function readJson(path: string): any | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error: any) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

function jobPaths(dir: string, id?: string): { request: string; result: string } {
  if (!/^[0-9a-f-]{36}$/.test(id ?? '')) throw new Error('invalid review job ID')
  return { request: join(dir, `job-${id}.json`), result: join(dir, `job-${id}-result.json`) }
}

// Новая итерация после замечаний начинается только с записанным решением по ним.
export function requireNote(state: any, iter: number): void {
  if (!state?.iter_notes?.some((note: any) => note.iter === iter)) {
    throw new Error('record the response to the previous review before starting a new iteration')
  }
}

export function activeReview(dir: string): any | null {
  const active = readJson(join(dir, 'active-job.json'))
  return active && !readJson(jobPaths(dir, active.id).result) && pidIsAlive(active.pid) ? active : null
}

export async function startReview({ dir, argv, doc, agent, beforeStart }: { dir: string; argv: string[]; doc: string; agent?: string | boolean; beforeStart?: () => Promise<void> }): Promise<{ result: 'pending'; id: string }> {
  mkdirSync(dir, { recursive: true })
  const pointer = join(dir, 'active-job.json')
  const hash = fileSha256(doc)
  const previous = readJson(pointer)
  const active = activeReview(dir)
  if (active) {
    if (active.hash !== hash) throw new Error('an earlier revision is still being reviewed')
    return { result: 'pending', id: active.id }
  }

  const previousResult = previous && readJson(jobPaths(dir, previous.id).result)
  if (previousResult?.verdict === 'ISSUES_REMAIN' && !previousResult.at_cap) {
    requireNote(readJson(join(dir, 'state.json')), previousResult.iter)
  }
  await beforeStart?.()

  const id = randomUUID()
  const paths = jobPaths(dir, id)
  const startedAt = new Date().toISOString()
  writeFileSync(paths.request, JSON.stringify({ argv, id, hash, agent, startedAt }))
  const child = spawn(process.execPath, [process.argv[1]!, 'review', 'background-worker', doc, id], {
    detached: true, stdio: 'ignore',
  })
  child.on('error', (error) => writeFileSync(paths.result, JSON.stringify({ error: error.message })))
  child.unref()
  const temporary = `${pointer}.${id}`
  writeFileSync(temporary, JSON.stringify({ id, hash, pid: child.pid }))
  renameSync(temporary, pointer)
  return { result: 'pending', id }
}

// Без --timeout ожидание не ограничено: агент запускает его одним фоновым вызовом и получает ответ, когда есть что делать.
export function waitTimeoutMs(flag: string | boolean | undefined): number {
  if (flag === undefined) return Infinity
  const minutes = Number(flag)
  if (!Number.isFinite(minutes) || minutes < 0) throw new Error('wait timeout must be non-negative')
  return minutes * 60_000
}

export interface WaitHooks {
  delay?: (ms: number) => Promise<void>
  now?: () => number
  parentPid?: () => number
}

export async function waitReview(dir: string, timeout: number, id?: string, hooks: WaitHooks = {}): Promise<any> {
  const pause = hooks.delay ?? delay
  const now = hooks.now ?? Date.now
  const parentPid = hooks.parentPid ?? (() => process.ppid)
  const parent = parentPid()
  const active = readJson(join(dir, 'active-job.json'))
  if (!active || (id && active.id !== id)) throw new Error('review job not found')
  const deadline = now() + timeout
  do {
    if (parentPid() !== parent) throw new Error('review wait aborted: parent process exited')
    const result = readJson(jobPaths(dir, active.id).result)
    if (result?.error) throw new Error(result.error)
    if (result) return result
    if (!pidIsAlive(active.pid)) throw new Error('review process exited without a result')
    const stalled = readStall(dir, now())
    if (stalled && timeout > 0) {
      // Один досрочный ответ на период тишины: маркер хранит задание и время последних байтов.
      const marker = join(dir, 'stall-reported')
      const period = `${active.id}:${stalled.stall.lastOutputAt}`
      if (!existsSync(marker) || readFileSync(marker, 'utf8') !== period) {
        writeFileSync(marker, period)
        return { result: 'pending', id: active.id, ...stalled }
      }
    }
    if (now() >= deadline) return { result: 'pending', id: active.id, ...stalled }
    await pause(Math.min(250, Math.max(1, deadline - now())))
  } while (true)
}

export function runReviewWorker(dir: string, id: string, doc: string): void {
  const paths = jobPaths(dir, id)
  const request = readJson(paths.request)
  if (!request) throw new Error('review request not found')
  const currentHash = () => fileSha256(doc)
  const outcome = (() => {
    try {
      if (currentHash() !== request.hash) return { error: 'draft changed before review started' }
      const run = spawnSync(process.execPath, [process.argv[1]!, 'review', 'next', ...request.argv], {
        encoding: 'utf8', env: { ...process.env, DEV_KIT_DOC_REVIEW_JOB: id },
      })
      if (run.status !== 0) return { error: run.error?.message || run.stderr.trim() || `exit ${run.status}` }
      if (currentHash() !== request.hash) return { error: 'draft changed during review' }
      return JSON.parse(run.stdout)
    } catch (error: any) {
      return { error: error.message }
    }
  })()
  const state = readJson(join(dir, 'state.json'))
  appendFileSync(join(dir, 'usage.jsonl'), JSON.stringify({
    id, agent: request.agent, startedAt: request.startedAt, finishedAt: new Date().toISOString(),
    iteration: outcome.iter, model: state?.model, modelSource: state?.model ? 'profile' : undefined,
    sessionId: outcome.session_id, outcome: outcome.error ? 'failed' : outcome.verdict,
  }) + '\n')
  const temporary = `${paths.result}.tmp`
  writeFileSync(temporary, JSON.stringify(outcome))
  renameSync(temporary, paths.result)
}

function readJsonLines(path: string): any[] {
  try {
    return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
  } catch (error: any) {
    if (error.code !== 'ENOENT') throw error
    return []
  }
}

export function readSessionUsage({ path, since, until }: { path: string; since?: string; until?: string }): SessionUsageReport {
  const start = Date.parse(since ?? '')
  const end = Date.parse(until ?? '')
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
    throw new Error('session usage requires a valid --since and --until interval')
  }
  const totals = { calls: 0, input: 0, cachedInput: 0, output: 0, uncachedInput: 0 }
  let previous = 0
  let firstLimit: any
  let lastLimit: any
  let recognised = false
  // Claude Code пишет один вызов несколькими записями с общим message.id; считаем последнюю (в ней итоговый output).
  const claudeCalls = new Map<string, { time: number; usage: any }>()
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line) continue
    let event: any
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    const payload = event.payload
    if (event.type === 'assistant' && event.message?.usage) {
      recognised = true
      const time = Date.parse(event.timestamp)
      if (Number.isFinite(time) && time >= start && time <= end) claudeCalls.set(event.message.id ?? event.uuid ?? `line-${claudeCalls.size}`, { time, usage: event.message.usage })
      continue
    }
    if (event.type !== 'event_msg' || payload?.type !== 'token_count') continue
    recognised = true
    const time = Date.parse(event.timestamp)
    const count = payload.info?.total_token_usage?.total_tokens
    const usage = count > previous ? payload.info.last_token_usage : undefined
    if (Number.isFinite(count)) previous = Math.max(count, previous)
    if (!Number.isFinite(time) || time < start || time > end) continue
    const primary = payload.rate_limits?.primary
    if (primary?.window_minutes === 300 && Number.isFinite(primary.used_percent)) {
      const reading = { timestamp: event.timestamp, usedPercent: primary.used_percent, resetsAt: primary.resets_at }
      firstLimit ??= reading
      lastLimit = reading
    }
    if (!usage || !Number.isFinite(usage.input_tokens) || !Number.isFinite(usage.output_tokens)) continue
    totals.calls++
    totals.input += usage.input_tokens
    totals.cachedInput += usage.cached_input_tokens ?? 0
    totals.output += usage.output_tokens
  }
  for (const { usage } of claudeCalls.values()) {
    const cached = usage.cache_read_input_tokens ?? 0
    const input = (usage.input_tokens ?? 0) + cached + (usage.cache_creation_input_tokens ?? 0)
    if (!Number.isFinite(input) || !Number.isFinite(usage.output_tokens)) continue
    totals.calls++
    totals.input += input
    totals.cachedInput += cached
    totals.output += usage.output_tokens
  }
  if (!recognised) throw new Error('session log has no known token usage events (expected Codex token_count or Claude Code assistant usage)')
  totals.uncachedInput = totals.input - totals.cachedInput
  return { totals, accountLimit: firstLimit ? { first: firstLimit, last: lastLimit } : null }
}

export function reviewUsage(dir: string): { iterations: any[]; usage: any[] } {
  return {
    iterations: readJsonLines(join(dir, 'usage.jsonl')),
    usage: readJsonLines(join(dir, 'token-usage.jsonl')),
  }
}
