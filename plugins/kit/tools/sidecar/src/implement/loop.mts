// Петля implement: портирована из прежнего implement-скилла (scripts) —
// тексты промптов и сообщения об ошибках сохранены дословно (контракт SKILL.md).
// Codex-специфика (runCheckpoint/resolveCodexProfile) заменена на адаптерные
// resolveProfile + runBackend; state живёт в <cwd>/.sidecar-implement/<slug>/ и прячется
// в .gitignore при первой инициализации. Не трогает git — никогда, кроме read-only rev-parse HEAD.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import {
  acquireLock,
  ensureGitignore,
  fail,
  headSha,
  loadState,
  parseArgs,
  resolveTarget,
  saveState,
  stateDirFor,
} from '../common.mts'
import type { BackendId } from '../adapters/index.mts'
import { resolveProfile, saveChoice, type Resolution } from '../profiles.mts'
import { runBackend } from '../runner.mts'
import { buildInitialPrompt, buildResumePrompt, parseCompletion, type Completion } from './prompts.mts'

// ---------- constants ----------
const DEFAULT_MAX_CHECKPOINTS = 14; // handoff round-trips with Claude also consume checkpoints
const HARD_MAX_CHECKPOINTS = 20;
const DEFAULT_TIMEOUT_MIN = 45; // overridable via --timeout=<minutes>
const HARD_TIMEOUT_MIN = 120;
const STATE_ROOT = '.sidecar-implement';
const MAX_RESULT_CHARS = 40000;
const TERMINAL_STATUSES = new Set(["complete", "blocked", "checkpoint-cap", "aborted"]);

interface StateDir { slug: string; dir: string; root: string }

// ---------- CLI helpers ----------
function requirePlanPath(positional: string[]): string {
  if (positional.length === 0) fail('plan-path is required');
  return positional[0]!;
}

// ---------- state ----------
function initState({ planInfo, slug, runCwd, maxCheckpoints, effort, model, baseSha, profile, agent, adapterExtra, timeoutMin }: {
  planInfo: { rel: string }
  slug: string
  runCwd: string
  maxCheckpoints: number
  effort: string
  model: string | null
  baseSha: string | null
  profile: string
  agent: BackendId
  adapterExtra: Record<string, unknown>
  timeoutMin: number | null
}): any {
  return {
    plan_path: planInfo.rel,
    plan_slug: slug,
    run_cwd: runCwd,
    base_sha: baseSha,
    session_id: null,
    checkpoint: 0,
    pending_checkpoint: null,
    max_checkpoints: maxCheckpoints,
    status: "active",
    profile,
    agent,
    model,
    effort,
    adapter_extra: adapterExtra ?? {},
    timeout_min: timeoutMin ?? null,
    started_at: new Date().toISOString(),
    last_checkpoint_at: null,
    finished_at: null,
    checkpoint_notes: [],
  };
}

// ---------- shared checkpoint-running logic ----------
async function runOneCheckpoint({ stateDir, state, prompt, timeoutMs }: {
  stateDir: StateDir
  state: any
  prompt: string
  timeoutMs: number
}) {
  const checkpointNum = state.checkpoint + 1;
  if (checkpointNum > state.max_checkpoints) {
    fail(`checkpoint cap reached (checkpoint=${state.checkpoint}, max=${state.max_checkpoints}); call 'finish --reason=checkpoint-cap'`);
  }

  state.pending_checkpoint = checkpointNum;
  saveState(stateDir, state);

  const paths = {
    prompt: join(stateDir.dir, `checkpoint-${checkpointNum}-prompt.md`),
    report: join(stateDir.dir, `checkpoint-${checkpointNum}-message.md`),
    stdout: join(stateDir.dir, `checkpoint-${checkpointNum}-stdout.jsonl`),
    settings: join(stateDir.dir, `checkpoint-${checkpointNum}-settings.json`),
  };
  writeFileSync(paths.prompt, prompt);
  // Статый message-файл прошлого (упавшего) прогона этого же чекпоинта обязан быть удалён
  // до запуска — иначе finalize/fallback прочитает старый отчёт (как unlink в исходном runCheckpoint).
  if (existsSync(paths.report)) { try { unlinkSync(paths.report); } catch {} }

  let result;
  try {
    result = await runBackend({
      backendId: state.agent as BackendId,
      cwd: state.run_cwd,
      timeoutMs,
      session: state.session_id ?? null,
      mode: 'write',
      model: state.model,
      effort: state.effort,
      extra: state.adapter_extra ?? {},
      paths,
      prompt,
    });
  } catch (err: any) {
    if (err.capturedSessionId && !state.session_id) {
      state.session_id = err.capturedSessionId;
      saveState(stateDir, state);
    }
    // hint не пишем здесь: финальный throw закрывает диспетчер cli/main.mts — он печатает
    // «sidecar: …» и «hint: …» ровно один раз. Иначе в stderr был бы двойной hint.
    throw err;
  }

  if (result.session && !state.session_id) state.session_id = result.session;

  const messageText = readFileSync(result.reportPath, "utf8");
  const completion: Completion = parseCompletion(messageText);

  state.checkpoint = checkpointNum;
  state.pending_checkpoint = null;
  state.last_checkpoint_at = new Date().toISOString();
  state.checkpoint_notes.push({ checkpoint: checkpointNum, timed_out: false });

  if (completion.done && !completion.blocked) {
    state.status = "complete-pending"; // becomes "complete" on `finish`
  } else if (completion.done && completion.blocked) {
    state.status = "blocked-pending"; // becomes "blocked" on `finish`
    state.blocked_reason = completion.reason;
  } else if (completion.handoff) {
    state.status = "handoff-pending"; // Claude must act, then `resume --result-file=...`
    state.handoff_count = (state.handoff_count ?? 0) + 1;
    state.handoff_reason = completion.reason;
  }
  saveState(stateDir, state);

  return {
    checkpoint: checkpointNum,
    message_path: relative(state.run_cwd, result.reportPath),
    state_dir: relative(state.run_cwd, stateDir.dir),
    session_id: state.session_id,
    done: completion.done,
    blocked: completion.blocked,
    blocked_reason: completion.blocked ? completion.reason : null,
    handoff: completion.handoff,
    handoff_reason: completion.handoff ? completion.reason : null,
    handoff_count: state.handoff_count ?? 0,
    needs_resume: !completion.done && !completion.handoff,
    at_cap: checkpointNum >= state.max_checkpoints,
    max_checkpoints: state.max_checkpoints,
    agent: state.agent as BackendId,
  };
}

function readResultFile({ flags, kind, cwd }: { flags: Record<string, string | boolean>; kind: string; cwd: string }): string | null {
  const given = flags["result-file"];
  if (kind === "timeout") {
    if (given) fail(`--result-file is only valid when resuming after a handoff or a completion signal (state was a plain timeout)`);
    return null;
  }
  if (!given || given === true) {
    fail(kind === "handoff"
      ? `run is waiting on a handoff: pass --result-file=<path> with the results of the requested commands`
      : `run signaled completion: to send it back for fixes pass --result-file=<path> with the verification failures`);
  }
  const abs = isAbsolute(given) ? given : resolve(cwd, given);
  if (!existsSync(abs) || !statSync(abs).isFile()) fail(`--result-file not found: ${given}`);
  const rel = relative(cwd, abs);
  if (rel.startsWith("..") || isAbsolute(rel)) fail(`--result-file must live inside the working directory (${cwd})`);
  const text = readFileSync(abs, "utf8").trim();
  if (!text) fail(`--result-file is empty: ${given}`);
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `[truncated: kept the last ${MAX_RESULT_CHARS} characters]\n${text.slice(-MAX_RESULT_CHARS)}`;
}

function resolveTimeoutMs(flags: Record<string, string | boolean>, profileTimeoutMin: number | null = null): number {
  const requestedTimeout = flags.timeout !== undefined ? Number(flags.timeout)
    : profileTimeoutMin != null ? Number(profileTimeoutMin) : null;
  if (requestedTimeout !== null && (!Number.isFinite(requestedTimeout) || requestedTimeout < 1)) {
    fail(`timeout must be a positive integer (minutes); got ${flags.timeout ?? profileTimeoutMin}`);
  }
  if (requestedTimeout !== null && requestedTimeout > HARD_TIMEOUT_MIN) {
    fail(`timeout exceeds hard cap of ${HARD_TIMEOUT_MIN} minutes`);
  }
  return (requestedTimeout ?? DEFAULT_TIMEOUT_MIN) * 60 * 1000;
}

// ---------- commands ----------
export async function cmdStatus(args: string[]): Promise<void> {
  const { positional } = parseArgs(args)
  const planPathArg = requirePlanPath(positional);
  const planInfo = resolveTarget(planPathArg, { label: 'plan' });
  const stateDir = stateDirFor(planInfo, STATE_ROOT, 'plan_path');
  const state = loadState(stateDir);
  if (!state) {
    process.stdout.write(JSON.stringify({ exists: false, state_dir: stateDir.dir }) + "\n");
    return;
  }
  process.stdout.write(JSON.stringify({ exists: true, state_dir: stateDir.dir, state }, null, 2) + "\n");
}

export async function cmdStart(args: string[]): Promise<void> {
  const { positional, flags } = parseArgs(args)
  const planPathArg = requirePlanPath(positional);
  const planInfo = resolveTarget(planPathArg, { label: 'plan' });
  const stateDir = stateDirFor(planInfo, STATE_ROOT, 'plan_path');

  // Профиль резолвится ДО создания state-директории: needs_choice не должен её оставлять
  // (паттерн cmdNext из review-петли).
  const preState = loadState(stateDir);
  if (preState) {
    fail(`plan already has a run in progress or finished (status=${preState.status}); use 'resume', 'status', or 'reset'`);
  }

  const resolved = resolveProfile({ cwd: planInfo.cwd, role: 'implement', flags });
  if (resolved.needsChoice) {
    process.stdout.write(JSON.stringify({ needs_choice: true, candidates: resolved.candidates, ...(resolved.hint ? { hint: resolved.hint } : {}) }) + '\n');
    return;
  }
  const resolution: Extract<Resolution, { needsChoice: false }> = resolved;
  let saved_path: string | undefined
  if (flags.save !== undefined) {
    if (flags.save !== 'project' && flags.save !== 'local') fail(`--save must be project|local; got ${flags.save}`)
    saved_path = saveChoice({ cwd: planInfo.cwd, scope: flags.save, role: 'implement', name: resolution.profile.profile })
  }

  if (!existsSync(stateDir.dir)) mkdirSync(stateDir.dir, { recursive: true });

  const releaseLock = acquireLock(stateDir);
  try {
    let state = loadState(stateDir);
    if (state) {
      fail(`plan already has a run in progress or finished (status=${state.status}); use 'resume', 'status', or 'reset'`);
    }

    const requestedMax = flags["max-checkpoints"] !== undefined ? Number(flags["max-checkpoints"]) : null;
    if (requestedMax !== null && (!Number.isFinite(requestedMax) || requestedMax < 1)) {
      fail(`--max-checkpoints must be a positive integer; got ${flags["max-checkpoints"]}`);
    }
    if (requestedMax !== null && requestedMax > HARD_MAX_CHECKPOINTS) {
      fail(`--max-checkpoints exceeds hard cap of ${HARD_MAX_CHECKPOINTS}`);
    }

    const timeoutMs = resolveTimeoutMs(flags, resolution.profile.timeoutMin);
    const baseSha = headSha(planInfo.cwd);

    state = initState({
      planInfo,
      slug: stateDir.slug,
      runCwd: planInfo.cwd,
      maxCheckpoints: requestedMax ?? resolution.profile.maxCheckpoints ?? DEFAULT_MAX_CHECKPOINTS,
      effort: resolution.profile.effort,
      model: resolution.profile.model,
      profile: resolution.profile.profile,
      agent: resolution.profile.agent,
      adapterExtra: resolution.profile.extra,
      timeoutMin: resolution.profile.timeoutMin,
      baseSha,
    });
    // При первой инициализации в git-репо прячем .sidecar-implement/ от git (как в review-петле).
    ensureGitignore(planInfo.cwd, `${STATE_ROOT}/`);
    saveState(stateDir, state);

    const prompt = buildInitialPrompt(planInfo.rel);
    const out = await runOneCheckpoint({ stateDir, state, prompt, timeoutMs });
    const json: Record<string, unknown> = { ...out }
    if (saved_path !== undefined) json.saved_path = saved_path
    process.stdout.write(JSON.stringify(json) + "\n");
  } finally {
    releaseLock();
  }
}

export async function cmdResume(args: string[]): Promise<void> {
  const { positional, flags } = parseArgs(args)
  const planPathArg = requirePlanPath(positional);
  const planInfo = resolveTarget(planPathArg, { label: 'plan' });
  const stateDir = stateDirFor(planInfo, STATE_ROOT, 'plan_path');

  const releaseLock = acquireLock(stateDir);
  try {
    const state = loadState(stateDir);
    if (!state) fail(`no state for ${planPathArg}; run 'start' first`);
    if (TERMINAL_STATUSES.has(state.status)) {
      fail(`run already finished with status=${state.status}; run 'reset' to start fresh`);
    }
    if (!state.session_id) {
      fail(`no session id captured yet for ${planPathArg}; the first checkpoint may still be pending — check 'status'`);
    }

    const kind = state.status === "handoff-pending" ? "handoff"
      : state.status === "complete-pending" ? "verification"
      : "timeout";
    const resultText = readResultFile({ flags, kind, cwd: planInfo.cwd });

    const timeoutMs = resolveTimeoutMs(flags, state.timeout_min ?? null);
    const prompt = buildResumePrompt({ planRel: planInfo.rel, kind, resultText });
    state.status = "active";
    const out = await runOneCheckpoint({ stateDir, state, prompt, timeoutMs });
    process.stdout.write(JSON.stringify(out) + "\n");
  } finally {
    releaseLock();
  }
}

export async function cmdFinish(args: string[]): Promise<void> {
  const { positional, flags } = parseArgs(args)
  const planPathArg = requirePlanPath(positional);
  const planInfo = resolveTarget(planPathArg, { label: 'plan' });
  const stateDir = stateDirFor(planInfo, STATE_ROOT, 'plan_path');
  const state = loadState(stateDir);
  if (!state) fail(`no state for ${planPathArg}`);

  const reason = flags.reason;
  const allowed = new Set(["complete", "blocked", "checkpoint-cap", "aborted"]);
  if (!reason || !allowed.has(reason)) fail(`--reason must be one of: ${[...allowed].join(", ")}`);

  state.status = reason;
  state.finished_at = new Date().toISOString();

  const summary = buildFinalSummary(state, stateDir);

  if (reason === "complete") {
    // Clean run: nothing left to resume or inspect, so remove the whole service
    // directory (state.json, checkpoint prompts/messages/stdout, .lock) rather than
    // leaving it behind. The full summary still goes out inline on stdout.
    rmSync(stateDir.dir, { recursive: true, force: true });
    process.stdout.write(JSON.stringify({
      reason,
      summary_path: null,
      cleaned_up: true,
      summary,
      state,
    }) + "\n");
    return;
  }

  saveState(stateDir, state);
  const summaryPath = join(stateDir.dir, "final-summary.md");
  writeFileSync(summaryPath, summary);

  process.stdout.write(JSON.stringify({
    reason,
    summary_path: relative(planInfo.cwd, summaryPath),
    cleaned_up: false,
    state,
  }) + "\n");
}

export function buildFinalSummary(state: any, stateDir: { dir: string }): string {
  const lines: string[] = [];
  lines.push(`# sidecar-implement summary — ${state.plan_path}`);
  lines.push("");
  lines.push(`- **Status:** ${state.status}`);
  lines.push(`- **Checkpoints run:** ${state.checkpoint} / ${state.max_checkpoints}`);
  lines.push(`- **Session id:** \`${state.session_id ?? "(none captured)"}\``);
  lines.push(`- **Base SHA:** \`${state.base_sha ?? "(not a git repo)"}\``);
  lines.push(`- **Agent/Profile:** ${state.agent ?? "codex"}/${state.profile ?? "codex"}${state.adapter_extra?.modelProvider ? `, provider=${state.adapter_extra.modelProvider}` : ""}`);
  lines.push(`- **Model:** ${state.model ?? "(from codex config)"}, effort=${state.effort}`);
  lines.push(`- **Started:** ${state.started_at}`);
  lines.push(`- **Finished:** ${state.finished_at ?? "(in progress)"}`);
  if (state.blocked_reason) lines.push(`- **Blocked reason:** ${state.blocked_reason}`);
  lines.push("");
  lines.push(`## Checkpoints`);
  lines.push("");
  if (state.checkpoint_notes.length === 0) {
    lines.push("_(no checkpoints recorded)_");
  } else {
    for (const c of state.checkpoint_notes) {
      lines.push(`- checkpoint ${c.checkpoint}${c.timed_out ? " (timed out, resumed)" : ""}`);
    }
  }
  lines.push("");
  lines.push(`## Checkpoint transcripts`);
  lines.push("");
  for (let i = 1; i <= state.checkpoint; i++) {
    lines.push(`- [checkpoint-${i}-message.md](./checkpoint-${i}-message.md)`);
  }
  return lines.join("\n") + "\n";
}

export async function cmdReset(args: string[]): Promise<void> {
  const { positional } = parseArgs(args)
  const planPathArg = requirePlanPath(positional);
  const planInfo = resolveTarget(planPathArg, { label: 'plan' });
  const stateDir = stateDirFor(planInfo, STATE_ROOT, 'plan_path');
  if (!existsSync(stateDir.dir)) {
    process.stdout.write(JSON.stringify({ archived: false, reason: "no state dir" }) + "\n");
    return;
  }
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const archive = `${stateDir.dir}.archived-${ts}`;
  renameSync(stateDir.dir, archive);
  process.stdout.write(JSON.stringify({
    archived: true,
    archive_path: relative(planInfo.cwd, archive),
  }) + "\n");
}

// ---------- usage ----------
function usageText(): string {
  return `Usage:
  sidecar implement status  <plan-path>
  sidecar implement start   <plan-path> [--max-checkpoints=N] [--timeout=<minutes>] [--profile=<name>] [--effort=medium] [--model=<name>] [--save=project|local]
  sidecar implement resume  <plan-path> [--result-file=<path>] [--timeout=<minutes>]
  sidecar implement finish  <plan-path> --reason=complete|blocked|checkpoint-cap|aborted
  sidecar implement reset   <plan-path>

Handoff: when start/resume prints handoff=true, the agent needs commands run that its sandbox cannot (installs, tests, Docker). Run them, write the report to a file inside the working directory, then "resume --result-file=<path>" (required in that state; also used to send failed verification back after done=true).
Agent (codex|claude|opencode) and its model come from .claude/dev-conventions.json (+ .claude/dev-conventions.local.json overrides): --profile > sidecar.implement.profile > sidecar.profile; unconfigured role prints {"needs_choice":true,…} and accepts --profile=X --save=project|local. Profile is fixed at 'start' and stored in state, so 'resume' keeps it.
Defaults: --max-checkpoints=${DEFAULT_MAX_CHECKPOINTS} (hard cap ${HARD_MAX_CHECKPOINTS}), --timeout=${DEFAULT_TIMEOUT_MIN} minutes (hard cap ${HARD_TIMEOUT_MIN}).
State: writes to ./.sidecar-implement/<plan-slug>/ in the current working directory.
Git: this sidecar never touches git except read-only 'rev-parse HEAD' to record a base SHA. No commit, ever — neither the sidecar nor the agent prompts it builds permit one.`;
}

function printUsage(): void {
  process.stdout.write(usageText() + "\n");
}

export { printUsage, usageText }
