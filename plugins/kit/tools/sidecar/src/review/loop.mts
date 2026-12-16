// Петля review: разбор/персист состояния, разбор репорта, финальная сводка, команды
// status/next/record-iteration/finish/reset. Тексты промптов и сообщения об ошибках —
// дословный контракт, не править формулировки. Backend-вызовы идут только через адаптеры
// (resolveProfile + runBackend + getBackend), специфика агентов в петле запрещена.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  acquireLock,
  ensureGitignore,
  fail,
  fileSha256,
  loadState,
  parseArgs,
  requireIntFlag,
  resolveTarget,
  resolveTimeoutMs,
  saveState,
  stateDirFor,
} from '../common.mts'
import type { BackendId, Backend } from '../adapters/index.mts'
import { getBackend } from '../adapters/index.mts'
import { resolveOrAsk, resolveProfile, saveChoiceFlag, SUBAGENT, type Resolution, type ReviewerId } from '../profiles.mts'
import { ensureReachable, subjectOfState, type ProbeSubject } from '../preflight.mts'
import { runBackend } from '../runner.mts'
import { activityOf, readStall } from '../stall.mts'
import { activeReview, requireNote } from './background.mts'
import { handoffIteration } from './handoff.mts'
import { buildFollowupPrompt, buildInitialPrompt } from './prompts.mts'

export const DEFAULT_MAX = 6
export const HARD_MAX = 10
const DEFAULT_TIMEOUT_MIN = 20 // overridable via --timeout=<minutes>
const HARD_TIMEOUT_MIN = 60
const STATE_ROOT = '.doc-review'

// Local / proxied backends sometimes end a turn with a status sentence ("I'll read the rest first") instead of a
// tool call, or break the Responses SSE event order. Both are retried automatically inside one `next` call, in
// the same session, up to this many times in total.
const MAX_AUTO_RETRIES = 2
const NO_VERDICT_NUDGE = `Your previous message ended without the report. Do not announce what you will do next: read whatever you still need with your tools right now, then reply with the complete review and finish with exactly one line "VERDICT: NO_MAJOR_ISSUES" or "VERDICT: ISSUES_REMAIN".`

export function parseReport(reportPath: string): { verdict: string | null; severities: Record<string, number>; blocking: number; total: number } {
  const text = readFileSync(reportPath, 'utf8')
  const verdict = parseVerdict(text)
  const severities = countSeverities(text)
  const blocking = (severities.critical || 0) + (severities.high || 0)
  const total = blocking + (severities.medium || 0) + (severities.low || 0)
  return { verdict, severities, blocking, total }
}

export function parseVerdict(text: string): string | null {
  const match = text.match(/^\s*VERDICT:\s*(NO_MAJOR_ISSUES|ISSUES_REMAIN)\b/m)
  return match ? match[1] : null
}

// Severity words a model may use instead of the requested English ones (local models drift to the document's
// language). Mapped to the canonical keys so the counters and the blocking count stay correct.
const SEVERITY_WORDS: Record<string, string> = {
  critical: 'critical', критическая: 'critical', критичная: 'critical', критический: 'critical', критичный: 'critical',
  high: 'high', высокая: 'high', высокий: 'high',
  medium: 'medium', средняя: 'medium', средний: 'medium',
  low: 'low', низкая: 'low', низкий: 'low',
}
const SEVERITY_ALT = Object.keys(SEVERITY_WORDS).join('|')
// 1) `**Severity**: low`, `Severity: low`, `**Severity:** low`, `Серьёзность: низкая`
const SEVERITY_LABELLED_RE = new RegExp(`(?:severity|серь[её]зность|важность)\\**\\s*:\\s*\\**\\s*\\(?(${SEVERITY_ALT})(?![\\p{L}\\p{N}])`, 'giu')
// 2) a finding bullet that starts with the severity in brackets: `- (низкая) Секция…`, `* [high] …`
const SEVERITY_BULLET_RE = new RegExp(`^\\s*(?:[-*]|\\d+[.)])\\s*[(\\[](${SEVERITY_ALT})[)\\]]`, 'gimu')

export function countSeverities(text: string): Record<string, number> {
  const counts: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0 }
  for (const re of [SEVERITY_LABELLED_RE, SEVERITY_BULLET_RE]) {
    for (const m of text.matchAll(re)) counts[SEVERITY_WORDS[m[1]!.toLowerCase()]] += 1
  }
  return counts
}

export function resolveDocType(explicit: string | null, docRel: string): string {
  if (explicit) {
    if (!['plan', 'design', 'test-plan'].includes(explicit)) {
      fail(`--type must be one of: plan, design, test-plan (or omit for auto-detect); got ${explicit}`)
    }
    return explicit
  }
  // Auto-detect from path. Normalize separators so the heuristic works on any OS.
  const norm = docRel.replace(/\\/g, '/').toLowerCase()
  // Test plans (Stage A of two-stage planning): `<feature>-tests.md` / `<feature>-test-plan.md`. Checked before `plans/`.
  if (/(-tests|-test-plan)\.md$/.test(norm)) return 'test-plan'
  if (/(^|\/)plans\//.test(norm)) return 'plan'
  if (/(^|\/)(design-docs|design|proposals)\//.test(norm)) return 'design'
  // Fallback: treat as plan (the harsher, claim-checking prompt). The skill explains how to override.
  return 'plan'
}

function initState({ docInfo, slug, max, effort, model, focus, type, profile, agent, adapterExtra, timeoutMin, stallMin }: {
  docInfo: { rel: string }
  slug: string
  max: number
  effort: string
  model: string | null
  focus: string | null
  type: string
  profile: string
  agent: ReviewerId
  adapterExtra: Record<string, unknown>
  timeoutMin: number | null
  stallMin: number | null
}): any {
  return {
    doc_path: docInfo.rel,
    doc_slug: slug,
    doc_type: type,
    session_id: null,
    iter: 0,
    pending_iter: null,
    max,
    profile,
    agent,
    effort,
    model,
    adapter_extra: adapterExtra ?? {},
    timeout_min: timeoutMin ?? null,
    stall_min: stallMin,
    focus,
    status: 'active',
    started_at: new Date().toISOString(),
    last_iter_at: null,
    last_verdict: null,
    iter_notes: [],
  }
}

function isTransient(backend: Backend, err: any): boolean {
  let text = String(err?.stderrTail ?? '')
  try {
    if (err?.stdoutPath && existsSync(err.stdoutPath)) text += '\n' + readFileSync(err.stdoutPath, 'utf8').slice(-8000)
  } catch {}
  return backend.transient?.(text) ?? false
}

function requireDocPath(positional: string[]): string {
  if (positional.length === 0) fail('doc-path is required')
  return positional[0]!
}

export function acquireLaunchLock(dir: string): () => void {
  const lockDir = join(dir, 'launch')
  mkdirSync(lockDir, { recursive: true })
  return acquireLock({ dir: lockDir })
}

export async function cmdStatus(args: string[]): Promise<void> {
  const { positional } = parseArgs(args)
  const docPathArg = requireDocPath(positional)
  const docInfo = resolveTarget(docPathArg, { label: 'doc' })
  const stateDir = stateDirFor(docInfo, STATE_ROOT, 'doc_path')
  const state = loadState(stateDir)
  if (!state) {
    process.stdout.write(JSON.stringify({ exists: false, state_dir: stateDir.dir }) + '\n')
    return
  }
  process.stdout.write(JSON.stringify({ exists: true, state_dir: stateDir.dir, state, ...readStall(stateDir.dir) }, null, 2) + '\n')
}

// Invoke the backend. A transient stream error or a turn that ends without a verdict is retried in the same
// session (up to MAX_AUTO_RETRIES in total) before the failure/empty verdict is surfaced.
async function runCliIteration({ docInfo, stateDir, state, iter, timeoutMs }: {
  docInfo: { rel: string; cwd: string }
  stateDir: { dir: string }
  state: any
  iter: number
  timeoutMs: number
}): Promise<{ reportPath: string; retries: number }> {
  const agent = state.agent as BackendId
  const backend = getBackend(agent)
  let currentPrompt = iter === 1
    ? buildInitialPrompt(docInfo.rel, state.focus, state.doc_type)
    : buildFollowupPrompt(docInfo.rel, state.iter_notes ?? [], state.doc_type)
  let attempt = 0
  for (;;) {
    let result
    try {
      result = await runBackend({
        backendId: agent,
        cwd: docInfo.cwd,
        timeoutMs,
        // Reuse session_id whenever it's set — covers N>=2 (warm context)
        // and iter-1 retries after a crash (preserve reasoning).
        session: state.session_id ?? null,
        prompt: currentPrompt,
        mode: 'read',
        model: state.model,
        effort: state.effort,
        extra: state.adapter_extra ?? {},
        paths: {
          prompt: join(stateDir.dir, `iter-${iter}-prompt.md`),
          report: join(stateDir.dir, `iter-${iter}-report.md`),
          stdout: join(stateDir.dir, `iter-${iter}-stdout.jsonl`),
          settings: join(stateDir.dir, `iter-${iter}-claude-settings.json`),
        },
        jobId: process.env.DEV_KIT_DOC_REVIEW_JOB,
        usageFile: join(stateDir.dir, 'token-usage.jsonl'),
        iteration: iter,
        activity: activityOf(stateDir.dir, state),
      })
    } catch (err: any) {
      // Persist any captured session id so a resume is still possible.
      if (err.capturedSessionId && !state.session_id) {
        state.session_id = err.capturedSessionId
        saveState(stateDir, state)
      }
      if (attempt < MAX_AUTO_RETRIES && isTransient(backend, err)) {
        attempt++
        process.stderr.write(`transient stream error from the model backend, retrying (${attempt}/${MAX_AUTO_RETRIES})\n`)
        continue
      }
      // hint не пишем здесь: финальный throw закрывает диспетчер cli/main.mts — он печатает
      // «sidecar: …» и «hint: …» ровно один раз. Иначе в stderr был бы двойной hint.
      throw err
    }

    if (result.session && !state.session_id) state.session_id = result.session
    const hasVerdict = parseVerdict(readFileSync(result.reportPath, 'utf8')) !== null
    if (hasVerdict || !state.session_id || attempt >= MAX_AUTO_RETRIES) return { reportPath: result.reportPath, retries: attempt }
    attempt++
    process.stderr.write(`report has no VERDICT line (turn ended early), asking the model to continue (${attempt}/${MAX_AUTO_RETRIES})\n`)
    saveState(stateDir, state)
    currentPrompt = NO_VERDICT_NUDGE
  }
}

// Нужно диспетчеру: у субагента нет фоновой задачи. Ошибку разрешения профиля покажет обычный путь.
export function usesSubagent(docInfo: { cwd: string }, stateDir: { dir: string }, flags: Record<string, string | boolean>): boolean {
  const state = loadState(stateDir)
  if (state) return state.agent === SUBAGENT
  try {
    const resolution = resolveProfile({ cwd: docInfo.cwd, role: 'review', flags })
    return !resolution.needsChoice && resolution.profile.agent === SUBAGENT
  } catch {
    return false
  }
}

// У субагента нет фоновой задачи, поэтому проверка startReview читает вердикт из state.
export function requireRecordedResponse(stateDir: { dir: string }): void {
  const state = loadState(stateDir)
  if (state?.last_verdict?.verdict !== 'ISSUES_REMAIN' || state.iter >= state.max) return
  requireNote(state, state.iter)
}

// Завершённый прогон ответит прежним «review already finished»: проба ему не нужна и не должна подменять этот ответ.
const needsReach = (state: { status?: string } | null): boolean => !state?.status || state.status === 'active'

// Воркер фонового ревью пробу не повторяет: родительский `next --background` проверил хост под замком запуска.
const reachable = (cwd: string, subject: ProbeSubject, pinned: boolean): Promise<unknown> =>
  process.env.DEV_KIT_DOC_REVIEW_JOB ? Promise.resolve() : ensureReachable({ cwd, subject, pinned })

// Проба перед стартом фонового задания. Ошибки разрешения профиля и needs_choice здесь молча пропускаются:
// их, как и раньше, сообщит сам запуск круга.
export async function probeBeforeBackground(docInfo: { cwd: string }, stateDir: { dir: string }, flags: Record<string, string | boolean>): Promise<void> {
  const state = loadState(stateDir)
  if (state) {
    if (needsReach(state)) await ensureReachable({ cwd: docInfo.cwd, subject: subjectOfState(state), pinned: true })
    return
  }
  let resolution: Resolution
  try {
    resolution = resolveProfile({ cwd: docInfo.cwd, role: 'review', flags })
  } catch {
    return
  }
  if (!resolution.needsChoice) await ensureReachable({ cwd: docInfo.cwd, subject: resolution.profile, pinned: false })
}

export async function cmdNext(args: string[]): Promise<void> {
  const { positional, flags } = parseArgs(args)
  const docPathArg = requireDocPath(positional)
  const docInfo = resolveTarget(docPathArg, { label: 'doc' })
  const stateDir = stateDirFor(docInfo, STATE_ROOT, 'doc_path')

  // Профиль резолвится ДО создания state-директории: needs_choice не должен её оставлять.
  let saved_path: string | undefined
  const preState = loadState(stateDir)
  let resolution: Extract<Resolution, { needsChoice: false }> | null = null
  if (!preState) {
    // `--agent` (наследие doc-review) — только метка хоста для usage-лога (см. cli.mts →
    // background.mts); backend выбирается `--profile`/`--backend`/конфиггом, никогда из `--agent`.
    resolution = resolveOrAsk({ cwd: docInfo.cwd, role: 'review', flags })
    if (!resolution) return
    await reachable(docInfo.cwd, resolution.profile, false)
    saved_path = saveChoiceFlag({ cwd: docInfo.cwd, role: 'review', flags, name: resolution.profile.profile })
  } else {
    if (needsReach(preState)) await reachable(docInfo.cwd, subjectOfState(preState), true)
  }

  if (!existsSync(stateDir.dir)) mkdirSync(stateDir.dir, { recursive: true })

  const releaseLock = acquireLock(stateDir)
  try {
    let state = loadState(stateDir)

    const requestedMax = requireIntFlag(flags.max, '--max', HARD_MAX)

    // Профиль зафиксирован на первом `next` и лежит в state; возобновления его переиспользуют.
    const profileTimeoutMin = state ? (state.timeout_min ?? null) : resolution!.profile.timeoutMin
    const agent = state?.agent ?? resolution?.profile.agent
    const timeoutMs = agent === SUBAGENT ? 0 : resolveTimeoutMs({ flags, profileTimeoutMin, defaultMin: DEFAULT_TIMEOUT_MIN, hardMin: HARD_TIMEOUT_MIN })

    const explicitType = typeof flags.type === 'string' ? flags.type : null

    if (!state) {
      const docType = resolveDocType(explicitType, docInfo.rel)
      state = initState({
        docInfo,
        slug: stateDir.slug,
        max: requestedMax ?? DEFAULT_MAX,
        effort: resolution!.profile.effort,
        model: resolution!.profile.model,
        profile: resolution!.profile.profile,
        agent: resolution!.profile.agent,
        adapterExtra: resolution!.profile.extra,
        timeoutMin: resolution!.profile.timeoutMin,
        stallMin: resolution!.profile.stallMin,
        focus: typeof flags.focus === 'string' ? flags.focus : null,
        type: docType,
      })
      writeFileSync(join(stateDir.dir, 'initial-prompt.md'), buildInitialPrompt(docInfo.rel, state.focus, state.doc_type))
      writeFileSync(join(stateDir.dir, 'followup-prompt.md'), '(populated per iteration at iter-N-prompt.md)\n')
      // При первой инициализации в git-репо прячем .doc-review/ от git.
      ensureGitignore(docInfo.cwd, `${STATE_ROOT}/`)
      saveState(stateDir, state)
    } else {
      // Allow overriding max/focus/effort/model/type on resume; harmless if same.
      if (requestedMax !== null) state.max = requestedMax
      if (flags.effort) state.effort = flags.effort
      if (flags.model) state.model = flags.model
      if (typeof flags.focus === 'string') state.focus = flags.focus
      if (explicitType) state.doc_type = resolveDocType(explicitType, docInfo.rel)
      // Back-fill doc_type on older state files that predate this flag.
      if (!state.doc_type) state.doc_type = resolveDocType(null, docInfo.rel)
      // У субагента нет файла результата фоновой задачи: если flow прервался, вердикт читается отсюда.
      if (state.status === 'converged-pending' && state.handoff_result?.doc_hash === fileSha256(docInfo.abs)) {
        process.stdout.write(JSON.stringify(state.handoff_result.output) + '\n')
        return
      }
      if (state.status && state.status !== 'active') {
        fail(`review already finished with status=${state.status}; run 'reset' to start fresh`)
      }
    }

    // Determine iteration to run.
    const candidateIter = state.pending_iter ?? state.iter + 1
    if (candidateIter > state.max) {
      fail(`iteration cap reached (iter=${state.iter}, max=${state.max}); call 'finish --reason=cap-hit'`)
    }

    // Record pending_iter so a crash mid-call is recoverable.
    state.pending_iter = candidateIter
    saveState(stateDir, state)

    let iteration: { reportPath: string; retries: number }
    if (agent === SUBAGENT) {
      const step = handoffIteration({
        doc: docInfo, dir: stateDir.dir, state, iter: candidateIter,
        maxRetries: MAX_AUTO_RETRIES, hasVerdict: (text) => parseVerdict(text) !== null,
      })
      saveState(stateDir, state)
      if (!step.done) {
        process.stdout.write(JSON.stringify({ ...step.task, ...(saved_path !== undefined ? { saved_path } : {}) }) + '\n')
        return
      }
      iteration = step
    } else {
      iteration = await runCliIteration({ docInfo, stateDir, state, iter: candidateIter, timeoutMs })
    }
    const { reportPath, retries } = iteration

    const parsed = parseReport(reportPath)
    const converged = parsed.verdict === 'NO_MAJOR_ISSUES'

    // Finalize state for this iteration.
    state.iter = candidateIter
    state.pending_iter = null
    delete state.handoff
    state.last_iter_at = new Date().toISOString()
    state.last_verdict = {
      blocking: parsed.blocking,
      total: parsed.total,
      verdict: parsed.verdict,
      converged,
      severities: parsed.severities,
    }
    if (converged) state.status = 'converged-pending' // becomes "converged" on `finish`

    const out: Record<string, unknown> = {
      iter: candidateIter,
      report_path: relative(docInfo.cwd, reportPath),
      status_path: relative(docInfo.cwd, join(stateDir.dir, 'state.json')),
      state_dir: relative(docInfo.cwd, stateDir.dir),
      session_id: state.session_id,
      verdict: parsed.verdict,
      converged,
      blocking_count: parsed.blocking,
      total_count: parsed.total,
      max: state.max,
      at_cap: candidateIter >= state.max,
      auto_retries: retries,
      agent,
    }
    if (agent === SUBAGENT) state.handoff_result = { doc_hash: fileSha256(docInfo.abs), output: out }
    saveState(stateDir, state)
    if (saved_path !== undefined) out.saved_path = saved_path
    process.stdout.write(JSON.stringify(out) + '\n')
  } finally {
    releaseLock()
  }
}

export async function cmdRecordIteration(args: string[]): Promise<void> {
  const { positional, flags } = parseArgs(args)
  const docPathArg = requireDocPath(positional)
  const docInfo = resolveTarget(docPathArg, { label: 'doc' })
  const stateDir = stateDirFor(docInfo, STATE_ROOT, 'doc_path')
  const state = loadState(stateDir)
  if (!state) fail(`no state for ${docPathArg}; run 'next' first`)
  if (state.iter < 1) fail(`no completed iteration to record against`)

  const iter = state.iter
  const appliedPath = join(stateDir.dir, `iter-${iter}-applied.md`)
  if (existsSync(appliedPath)) fail(`iter-${iter}-applied.md already exists; cannot record twice`)

  const note = typeof flags.note === 'string' ? flags.note.trim() : ''
  const noChanges = flags['no-changes'] === true || flags['no-changes'] === 'true'

  if (noChanges) {
    const body = `# iter-${iter}-applied\n\n(no edits this round — all findings classified as nits or rejected)\n\n${note ? `**Note:** ${note}\n` : ''}`
    writeFileSync(appliedPath, body)
    if (!Array.isArray(state.iter_notes)) state.iter_notes = []
    state.iter_notes.push({ iter, note: note || '(no changes)', no_changes: true })
    saveState(stateDir, state)
    process.stdout.write(JSON.stringify({ iter, no_changes: true, applied_path: relative(docInfo.cwd, appliedPath) }) + '\n')
    return
  }

  if (!note) fail(`--note is required unless --no-changes is passed`)

  const body = `# iter-${iter}-applied\n\n**Note:** ${note}\n`
  writeFileSync(appliedPath, body)

  if (!Array.isArray(state.iter_notes)) state.iter_notes = []
  state.iter_notes.push({ iter, note, no_changes: false })
  saveState(stateDir, state)

  process.stdout.write(JSON.stringify({
    iter,
    no_changes: false,
    applied_path: relative(docInfo.cwd, appliedPath),
  }) + '\n')
}

export async function cmdFinish(args: string[]): Promise<void> {
  const { positional, flags } = parseArgs(args)
  const docPathArg = requireDocPath(positional)
  const docInfo = resolveTarget(docPathArg, { label: 'doc' })
  const stateDir = stateDirFor(docInfo, STATE_ROOT, 'doc_path')
  const state = loadState(stateDir)
  if (!state) fail(`no state for ${docPathArg}`)

  const reason = flags.reason
  const allowed = new Set(['converged', 'cap-hit', 'aborted'])
  if (!reason || !allowed.has(reason)) fail(`--reason must be one of: ${[...allowed].join(', ')}`)

  state.status = reason
  state.finished_at = new Date().toISOString()
  saveState(stateDir, state)

  const summary = buildFinalSummary(state, stateDir, docInfo)
  const summaryPath = join(stateDir.dir, 'final-summary.md')
  writeFileSync(summaryPath, summary)

  process.stdout.write(JSON.stringify({
    reason,
    summary_path: relative(docInfo.cwd, summaryPath),
    state,
  }) + '\n')
}

export function buildFinalSummary(state: any, stateDir: { dir: string }, docInfo: { cwd: string }): string {
  const lines: string[] = []
  lines.push(`# Doc review summary — ${state.doc_path}`)
  lines.push('')
  lines.push(`- **Status:** ${state.status}`)
  lines.push(`- **Iterations run:** ${state.iter} / ${state.max}`)
  lines.push(`- **Session id:** \`${state.session_id ?? '(none captured)'}\``)
  lines.push(`- **Profile:** ${state.profile ?? 'codex'}${state.agent ? `, agent=${state.agent}` : ''}${state.model_provider ? `, provider=${state.model_provider}` : ''}${state.codex_profile ? `, codex-profile=${state.codex_profile}` : ''}`)
  lines.push(`- **Model:** ${state.model ?? '(from backend config)'}, effort=${state.effort}`)
  lines.push(`- **Started:** ${state.started_at}`)
  lines.push(`- **Finished:** ${state.finished_at ?? '(in progress)'}`)
  if (state.focus) lines.push(`- **Focus:** ${state.focus}`)
  lines.push('')
  lines.push(`## Per-iteration edits`)
  lines.push('')
  const notes = state.iter_notes ?? []
  if (notes.length === 0) {
    lines.push('_(no iterations recorded edits)_')
  } else {
    for (const c of notes) {
      const tag = c.no_changes ? '_(no changes)_' : '**edits**'
      lines.push(`- **iter ${c.iter}** ${tag}: ${c.note}`)
    }
  }
  lines.push('')
  lines.push(`## Last verdict`)
  lines.push('')
  if (state.last_verdict) {
    lines.push(`- **verdict:** \`${state.last_verdict.verdict ?? '(missing)'}\``)
    lines.push(`- **blocking:** ${state.last_verdict.blocking} (critical+high)`)
    lines.push(`- **total findings:** ${state.last_verdict.total}`)
    lines.push(`- **severities:** ${JSON.stringify(state.last_verdict.severities)}`)
  } else {
    lines.push('_(no verdict recorded)_')
  }
  lines.push('')
  // Remaining medium/low findings from the last report, if available.
  if (state.iter > 0) {
    const lastReportPath = join(stateDir.dir, `iter-${state.iter}-report.md`)
    if (existsSync(lastReportPath)) {
      const nits = extractNitFindings(readFileSync(lastReportPath, 'utf8'))
      if (nits.length > 0) {
        lines.push(`## Remaining medium/low items worth considering`)
        lines.push('')
        for (const n of nits) lines.push(`- ${n}`)
        lines.push('')
      }
    }
  }
  lines.push(`## Per-iteration reports`)
  lines.push('')
  for (let i = 1; i <= state.iter; i++) {
    lines.push(`- [iter-${i}-report.md](./iter-${i}-report.md)`)
    lines.push(`- [iter-${i}-applied.md](./iter-${i}-applied.md)`)
  }
  return lines.join('\n') + '\n'
}

export function extractNitFindings(text: string): string[] {
  // Very loose heuristic: collect lines that pair a medium/low severity with the preceding/next Location.
  const out: string[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(/\*\*Severity\*\*:\s*(medium|low)\b/i)
    if (!m) continue
    // Look for Location within next 4 lines.
    let location = ''
    let issue = ''
    for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
      const ml = lines[j]!.match(/\*\*Location\*\*:\s*(.+)/i)
      if (ml) location = ml[1]!.trim()
      const mi = lines[j]!.match(/\*\*Issue\*\*:\s*(.+)/i)
      if (mi) issue = mi[1]!.trim()
    }
    out.push(`[${m[1]}] ${location}${location && issue ? ' — ' : ''}${issue}`)
  }
  return out
}

export async function cmdReset(args: string[]): Promise<void> {
  const { positional } = parseArgs(args)
  const docPathArg = requireDocPath(positional)
  const docInfo = resolveTarget(docPathArg, { label: 'doc' })
  const stateDir = stateDirFor(docInfo, STATE_ROOT, 'doc_path')
  if (!existsSync(stateDir.dir)) {
    process.stdout.write(JSON.stringify({ archived: false, reason: 'no state dir' }) + '\n')
    return
  }
  if (activeReview(stateDir.dir)) fail('review is still running; wait before resetting')
  const ts = new Date().toISOString().replace(/[:.]/g, '-')
  const archive = `${stateDir.dir}.archived-${ts}`
  renameSync(stateDir.dir, archive)
  process.stdout.write(JSON.stringify({
    archived: true,
    archive_path: relative(docInfo.cwd, archive),
  }) + '\n')
}

function usageText(): string {
  return `Usage:
  sidecar review status            <doc-path>
  sidecar review next              <doc-path> [--type=plan|design] [--max=N] [--timeout=<minutes>] [--profile=<name>] [--effort=medium] [--model=<name>] [--focus="..."] [--background] [--agent=<name>] [--save=project|local]
  sidecar review wait              <doc-path> [--timeout=<minutes>] [--id=<job-id>]
  sidecar review usage             <doc-path>
  sidecar review session-usage     --session-log=<path> --since=<iso> --until=<iso>
  sidecar review record-iteration  <doc-path> --note="..." [--no-changes]
  sidecar review finish            <doc-path> --reason=converged|cap-hit|aborted
  sidecar review reset             <doc-path>

Agent (codex|claude|opencode) and its model come from .claude/dev-conventions.json (+ .claude/dev-conventions.local.json overrides): --profile > sidecar.review.profile > sidecar.profile; unconfigured role prints {"needs_choice":true,…} and accepts --profile=X --save=project|local.
Defaults: --max=${DEFAULT_MAX} (hard cap ${HARD_MAX}), --timeout=${DEFAULT_TIMEOUT_MIN} minutes (hard cap ${HARD_TIMEOUT_MIN}).
--type auto-detects from path: /plans/ → plan, /design-docs|/design|/proposals/ → design; fallback is plan.
State: writes to ./.doc-review/<doc-slug>/ in the current working directory.
Git: this tool never touches git. The skill handles pre-flight dirty-doc checks and the optional final commit.`
}

function printUsage(): void {
  process.stdout.write(usageText() + '\n')
}

export { printUsage, usageText }
