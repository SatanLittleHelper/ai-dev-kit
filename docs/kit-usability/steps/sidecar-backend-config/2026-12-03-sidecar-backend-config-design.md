# Configurable Sidecar Agent (claude / codex / opencode) — Design

## Context

Two kit skills delegate work to a sidecar process: `kit:doc-review` (iterative doc/plan/test-plan review) and `kit:codex-implement` (delegated implementation of an approved plan). Each skill ships its own sidecar script (`scripts/doc-review.mjs`, `scripts/codex-implement.mjs`) plus an identical hand-synced copy of `scripts/profiles.mjs`. Every script spawns `codex` directly; "which model backend" is configurable only *inside* Codex (`codex.profiles`, inline `model_providers.*`). The agent CLI itself — Codex — is hardcoded, and the same mechanics are duplicated a third time inside `tools/flow` (`runners.mts` imports the skill scripts by path, `review.mts` re-resolves the `codex` config block, `cli/run.mts` imports `background.mjs`).

The developer wants to choose which sidecar agent CLI runs each role — `claude` (Claude Code CLI), `codex` (OpenAI Codex CLI) or `opencode` (OpenCode CLI) — configured through dev-conventions, with a new **local** dev-conventions file overriding the project one. The rewrite also consolidates the shared mechanics: both loops move into one new tool `plugins/kit/tools/sidecar/` (the repo's tool convention: a CLI under `cli/main.mts`, called in place by skills), and the skills become thin backend-agnostic drivers.

## Principle

**Mechanics live in code, intelligence lives in the host.** Profile resolution, backend selection, spawn/reuse/timeout/session capture, error classification with actionable hints, the "ask only when unconfigured + offer to save" flow — all of it is implemented in the sidecar tool (and reused by `flow` through the tool's JSON output). `SKILL.md` files keep only what needs a model's judgment: classifying findings, editing the doc, executing and judging handoff commands, final verification. All existing command JSON contracts stay compatible.

Terminology (used consistently in all touched docs): **host** — the agent running the skill (`--agent=<name>` in `doc-review next` keeps this meaning, for background accounting); **sidecar agent / backend** — the CLI the tool spawns (`codex` | `claude` | `opencode`).

## 1. Configuration

### 1.1 Files and merge

- `.claude/dev-conventions.json` — project config, as today.
- `.claude/dev-conventions.local.json` — **new**, personal override. Deep-merged over the project file (per-key, recursive for objects; arrays/scalars replaced wholesale), local wins. Kit installers never read or write it. `setup.sh` and `defaults/install-dev-conventions.sh` add it to the consuming project's `.gitignore` (idempotent). Secrets (tokens, personal backends, model choices) belong here; the `envKey` convention (env var *name* in config, value only in the environment) stays the rule for anything secret even in local.
- Every consumer obeys the merge: the sidecar tool's loader, `flow` (through the tool), and the agent-side rules — `rules/orchestrator.md` "Project Config" instructs to read both files and prefer local values, so `ticketPrefix`, `testing`, `sidecar` all honor it.

### 1.2 The `sidecar` block

```jsonc
{
  "sidecar": {
    "profile": "codex",                       // shared default profile for both roles
    "profiles": {
      "codex":    { "agent": "codex" },       // built-ins, may be redefined/extended per project
      "claude":   { "agent": "claude", "model": "sonnet" },
      "opencode": { "agent": "opencode", "model": "anthropic/claude-…#high" },
      "local":    { "agent": "codex", "model": "…", "provider": { "baseUrl": "…", "envKey": "LOCAL_LLM_API_KEY" } }
    },
    "review":    { "agent": "claude", "model": "sonnet", "timeoutMin": 20 },
    "implement": { "profile": "codex", "effort": "medium", "timeoutMin": 45, "maxCheckpoints": 14 }
  }
}
```

- Profile = named combination `{ agent, model, effort, timeoutMin, … }`; codex-specific backend fields (`provider`, `modelProvider`, `codexProfile`, `contextWindow`, `autoCompactTokenLimit`, placeholder rules) live inside a profile whose `agent` is `codex`, exactly as today.
- A role section accepts `profile` (a name), or `agent` directly (built-in profile of that agent), or `agent` + tuning; plus `model`/`effort`/`timeoutMin` (apply only to the role's default profile, same anti-leak rule as today) and role extras already existing (`maxCheckpoints` for implement).
- Resolution order (after merging local over project): profile/agent — CLI flags (`--profile` / `--backend`) → `sidecar.<role>.profile|.agent` → `sidecar.profile` → **nothing left ⇒ `needs_choice`** (see 1.3). There is **no fallback to the legacy `codex` block and no implicit built-in default** — the effective "default is codex" is produced by the kit-installed `sidecar.profile: "codex"`.
- model/effort/timeout: flags → `sidecar.<role>.*` (role's own default profile only) → profile fields → per-role built-in defaults (`effort` ignored by backends without it, see §2).
- If the legacy `codex` block exists and `sidecar` does not, `needs_choice` includes a one-time hint listing what to move (`codex.profile` → `sidecar.profile`, each `codex.profiles.*` → `sidecar.profiles.*` with `agent: "codex"` added, role sections likewise). Nothing reads the legacy block at run time.

### 1.3 Selection at run time: ask only when unconfigured, offer to save

`next`/`start` on a fresh loop prints instead of failing:

```json
{ "needs_choice": true,
  "candidates": [ { "profile": "codex", "agent": "codex", "model": "…", "note": "one-line description" } ],
  "hint": "…legacy codex block detected, move it…", "legacy": { "codex": "…effective values…" } }
```

Candidates = built-in profiles (`codex`, `claude`, `opencode`) whose `bin` resolves, plus config-defined profiles without `YOUR-…` placeholders. The host asks once (which agent/profile, then "save to project / local / don't save") and reruns with `--profile=X --save=project|local`. `--save` makes the tool itself write the minimal keys (`sidecar.<role>.profile`, or `sidecar.profile` when saving the shared default) into the chosen file — creating a JSON file if absent for `local`, merging into existing JSON otherwise. The resolved profile is stored in the loop's `state.json`; `resume` never asks or re-resolves (mid-run config edits do not switch a live session — same as today). Workflow-driven runs (`flow submit`) never ask: the tool resolves from config; `flow` stops passing `--profile`.

### 1.4 Kit defaults

`defaults/dev-conventions.defaults.json` is replaced by a `sidecar` block: `profile: "codex"`, `profiles.codex`, `profiles.local` (with the existing `YOUR-…` placeholders and `envKey: "LOCAL_LLM_API_KEY"`). `claude`/`opencode` are *not* written by the installer — they are built-in candidates; a project pins them by config (`sidecar.review.agent: "claude"`) or via the ask-and-save flow.

## 2. Tool `plugins/kit/tools/sidecar/`

### 2.1 Layout and CLI surface

```
plugins/kit/tools/sidecar/
  cli/main.mts            // argv parsing, two command groups, one JSON line on stdout
  src/config.mts          // dev-conventions.json + .local deep-merge loader; legacy-hint detection
  src/profiles.mts        // profile/role resolution, needs_choice + candidates, --save writer
  src/runner.mts          // spawn, deadline, lock, session/text capture protocol, result JSON
  src/adapters/{index,codex,claude,opencode}.mts
  src/review/…            // doc-review loop: state, iterations, verdict parsing, auto-retries, background/wait/usage
  src/implement/…         // implement loop: checkpoints, sentinel protocol (HANDOFF/BLOCKED), result-file resume
  test/*.test.mts
```

Node 24, no dependencies, `.mts`, `node --test 'plugins/kit/tools/sidecar/test/*.test.mts'` — repo tool convention. Skills invoke it in place: `node "<base>/../../tools/sidecar/cli/main.mts" …` (quoted absolute path; same permission-allowlist discipline as today).

Commands (flags and stdout JSON contracts mirror the current scripts, fields additive):

```
sidecar review    status|next|record-iteration|finish|reset|wait|usage  <doc> [--type=…] [--max=N] [--timeout=…] [--focus=…] [--profile=…] [--save=project|local] [--background] …
sidecar implement status|start|resume|finish|reset                       <plan> [--max-checkpoints=N] [--timeout=…] [--profile=…] [--save=…] [--result-file=…] …
```

### 2.2 Adapter interface

```ts
interface SidecarAdapter {
  id: "codex" | "claude" | "opencode";
  bin: string;                      // for existence check + install hint
  runSpec(o: { prompt: string; cwd: string; session?: string; mode: "read" | "write";
               model: string | null; effort: string; overrides: string[]; timeoutMs: number;
               reportPath: string }):
    { argv: string[]; parse: (stdout: string, reportPath: string) => { sessionId: string | null; text: string | null } }
}
```

Everything else — lock, `state.json`, deadline, retries, sentinel/verdict parsing, reports — is backend-agnostic in `runner`/loops. The codex inline-provider machinery (`-c model_providers.*` from `profiles.mjs`) moves into `adapters/codex.mts` unchanged (it is codex-specific by nature). The existing codex session-store scan (`~/.codex/sessions/`) stays as codex-adapter fallback when structured output lacks an id.

### 2.3 Per-backend invocations (golden-tested argv)

| | codex | claude | opencode |
|---|---|---|---|
| fresh run | `codex exec --json --output-last-message <report> [-m <model>] -c model_reasoning_effort=<effort> [-s <sandbox>] -c … "<prompt>"` | `claude -p --output-format json [--model <model>] [--allowedTools "Read Grep Glob" \| --permission-mode acceptEdits --allowedTools …] [--disallowedTools …] "<prompt>"` | `opencode run --format json --session <tool-generated uuid> [--model <provider/model[#variant]>] [--auto] "<prompt>"` |
| resume | `codex exec resume <id> …` | `claude -p --resume <id> …` | `opencode run --session <id> …` (id is ours) |
| session id | first JSONL `thread.started` (fallback: store scan) | `session_id` field of result JSON | generated UUID by the tool up front (`--session` creates-or-continues) |
| report text | `--output-last-message` file | `result` field, written by runner to `iter-N-report.md` | last assistant text part from `--format json`, written by runner |
| read mode | `-s read-only` | only read tools allowed; edits/bash denied by permission engine in `-p` | no `--auto`: permission-requiring calls cannot be approved non-interactively ⇒ effectively read-only; reinforced by the prompt ("you only read") |
| write mode | `-s workspace-write` | `--permission-mode acceptEdits` + `--allowedTools "Bash Edit Write Read Grep Glob"`, git-mutating commands denied via `--disallowedTools "Bash(git add *)" "Bash(git commit *)" "Bash(git push *)"`; residual risk covered by host verification (Step 3) | `--auto` |
| effort | `-c model_reasoning_effort` | ignored (no such knob) | optionally via model `#variant` suffix when configured |
| auth hints | `codex login`; install `npm install -g @openai/codex` | "log into Claude Code" (`claude` first-run auth); install per Claude Code docs | `opencode auth login`; install per OpenCode docs |

The honest parity caveat (accepted): claude/opencode have no OS-level sandbox like codex; read-only/write enforcement uses each CLI's own permission model + prompt constraints, and the implement loop keeps the hard independent verification at the end.

### 2.4 Errors and hints in code, troubleshooting out of docs

All failure surfaces return `{ ok: false, error, hint }` classified by code: missing bin → install command; auth error by stderr pattern (`codex login`, `Not logged in`, `authentication_required`, `401`) → login command; `state dir locked` → path to `.lock`; pending handoff → `pass --result-file=…`; plain timeout → resumable (`needs_resume`), not an error; malformed config (project or local) → file path + parse error. The `Troubleshooting` sections disappear from both SKILL.md files.

## 3. Skills

### 3.1 `kit:doc-review`

- Stays named `doc-review` (role name, not agent name). Scripts removed from the skill folder (`doc-review.mjs`, `profiles.mjs`, `background.mjs`; `background.test.mjs` moves to the tool's tests). SKILL.md rewritten backend-agnostic: "Codex" → "sidecar agent", every invocation through `tools/sidecar`. Announcements/reports state `agent=<backend> model=<…>` from the tool's JSON.
- Unchanged: the owner-personal section («Личные настройки пользователя»), review-lens definitions per `--type`, git discipline (Step 0 pre-flight warn, Step 4 post-loop commit offer — both host-side, the tool never touches git), classify/validate/apply/record contract, one-line-per-iteration reporting, "never begin implementation".
- The profile question is gone from the skill text: the host asks only when the tool returned `needs_choice` (§1.3), including the save choice.
- Background mode (`next --background`, `wait`, `usage`) moves with the loop into the tool; `--agent=<host>` label semantics preserved; `usage` becomes best-effort per backend (codex/claude parse token fields when present, null otherwise).

### 3.2 `codex-implement` → `sidecar-implement`

- Folder, `name`, frontmatter description, and every reference (rules, orchestrator table, README, CLAUDE.md) renamed. Hard constraints kept verbatim with "sidecar agent" for "Codex": never touches git; never deletes/moves the plan file; one call per whole plan; handoffs batched, judged, never softened; `finish` runs last; **never proposes a commit**; state dir `.sidecar-implement/<slug>/` (renamed; unfinished old runs start fresh — accepted, state is ephemeral; `.gitignore` untouched, cleaned on clean `finish`).
- JSON contract of `start/resume/finish/status/reset` identical to today plus the `needs_choice`/hint fields.

## 4. Flow tool and rules

### 4.1 `tools/flow`

- `runners.mts`, `cli/run.mts`: invoke `tools/sidecar` (`review next/wait/usage/…`) instead of importing skill script paths, addressing it by a `fileURLToPath`-relative path inside the plugin (`src/*` → `../../sidecar/cli/main.mts`, `cli/run.mts` → `../sidecar/cli/main.mts`) — tool→tool imports within the kit plugin are fine; it is only skills-installed-independently that cannot reach across, and that problem disappears here too.
- `review.mts`: its codex-block profile resolver is deleted — the sidecar resolves config (incl. local merge) itself; flow passes no `--profile`, reads `needs_choice` as an error (inside a task flow, unconfigured sidecar means: stop and tell the developer to configure it — the interactive ask belongs to the manual skill runs).
- `IMPLEMENT_METHODS`: `'codex-implement'` → `'sidecar-implement'`; `stage-work.mts` work-text updated accordingly. No state migration (in-flight tasks with the old method value are re-picked by editing `.flow/*.json` or re-running `flow start --implement=…`; noted in the commit message).

### 4.2 Rules, defaults, setup

- `rules/orchestrator.md`: read both dev-conventions files, local wins per-key; `codex` → `sidecar` in the routed-values list.
- `rules/skills/writing-plans.md`, `writing-test-plans.md`: minimal diff — «Codex review» → «sidecar review»; drop the `--profile=<rule-computed>` argument and the profile-chain prose (tool resolves; mechanics belong to flow/tool). Keep `--type/--max/--focus` (lens content).
- `rules/base/workflow-dependencies.md`: dependency row becomes "the CLI of the configured sidecar agent (`codex` | `claude` | `opencode`) — install only the one you use; `kit:doc-review` and `kit:sidecar-implement` run on whatever `sidecar` config selects"; local-profile placeholders hint unchanged, path `sidecar.profiles.local`.
- `defaults/`: new `sidecar` defaults (§1.4); installer writes only missing keys, never touches `dev-conventions.local.json`; `setup.sh` adds the local file to `.gitignore`.
- `kit:update-ai-dev-kit` and README: name updates + local-merge mention.

## Testing

- `tools/sidecar/test/*.test.mts`: config loader (project only / project+local deep-merge / malformed files); resolution chain (flags, role, global, empty ⇒ `needs_choice` with candidate filtering by installed bins and placeholder profiles, legacy-block hint); `--save` writes minimal keys to the right file and nothing else; golden argv per adapter × mode × fresh/resume; output parsers per backend (session id, report text) from recorded fixtures; verdict parsing + auto-retry; sentinel `IMPLEMENTATION_HANDOFF/BLOCKED` parsing; lock behavior; state cleanups on `finish` reasons; ported background `wait`/`usage`.
- Existing suites updated: `doc-review/test/background.test.mjs` deleted (ported), `tests/layout.test.mjs` (new folder/name pairs, removed scripts, marketplace untouched).
- Manual acceptance: `sidecar review next` with `sidecar.review.agent` flipped codex→claude→opencode without any other change; a full small-plan `implement` run on each backend including one handoff round; `flow submit` review stages pass with no `--profile` anywhere.

## Ready criteria

1. Neither SKILL.md contains backend-specific flags, spawn mechanics or a troubleshooting section; grep for `codex` outside the adapter/built-in-profile/option-list contexts yields no functional hits (incl. `tools/flow`).
2. Switching a role's agent is exactly one key in `sidecar` (project or local file).
3. Command JSON contracts are backward compatible (fields only added); `--agent` keeps its host-label meaning.
4. Codex-backend behavior on an equivalent config matches today's (argv goldens + ported tests), including the Responses-API check note and placeholder semantics.

## Roadmap & registry alignment (addendum, after the `kit-usability` rewrite in main)

- **This feature is the merged checkpoint of roadmap steps D2 + D3** (`docs/kit-usability/2026-12-03-kit-usability-roadmap.md`), by the owner's decision: one spec/plan for both skill conversions. D2/D3 wording is revised to this scope (D3's text points at the same step folder), the `D1` dependency of D2/D3 is dropped — this step establishes the «prose → `tools/<name>/`» pattern concretely, `D1` (its written convention + `update-ai-dev-kit`) remains a separate later step. Execution is driven by the roadmap tool: `pick D2 --step-slug sidecar-backend-config`, `mark --spec/--plan`, `close D2`; `D3` closes after the same PR lands.
- **Terminology collision resolved**: roadmap phase B's "adapters" are *delivery* adapters (registry → consumer agent). The spawn-side adapters of this spec are always called **backend adapters** in all texts.
- **`registry/components.json` is a composition mirror and must move in the same change**: skill entry `codex-implement` → `sidecar-implement` (new source path), plus a new `{"id": "tool:sidecar", "kind": "tool", "source": "./plugins/kit/tools/sidecar"}` entry. `registry/README.md` numbers updated if they enumerate components.
- **Backend output shapes are verified against the installed CLIs** (2026-12-03): `opencode run --format json` emits NDJSON events `{type: "step_start"|"text"|"step_finish", sessionID: "ses_…", part: …}` — final report = last `text` part, session id = any event's `sessionID` (not a UUID; session regex is adapter-owned), tokens = `step_finish.part.tokens`; `claude -p --output-format json` emits a single result object `{type:"result", subtype, result, session_id (uuid), is_error, usage{input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens}, api_error_*}` — a non-zero exit can still carry a parseable error result, so the parser must classify `is_error` (e.g. `api_error_status:429`) separately from a transport failure.
- **Test hook**: adapters resolve the executable as `process.env[`SIDECAR_BIN_${ID_UPPER}`] ?? bin`, letting tests inject fake CLI scripts via PATH-free env overrides (same idea the review background tests use today).

## Out of scope

- Running the two skills from hosts other than Claude Code («FOR CLAUDE CODE ONLY» stays; sidecar backend ≠ host).
- New backends beyond the three (the adapter interface is the extension seam).
- Migration of `.codex-implement/` or `.flow/*.json` state.
- Changing review-lens prompts, iteration caps defaults, or the owner-personal doc-review rules.
