---
name: sidecar-implement
description: "Delegates implementation of an already-approved plan (from writing-plans) to a single long-running sidecar agent session (backend from dev-conventions: codex | claude | opencode; workspace-write-equivalent permissions, never git). The sidecar agent chooses and drives its own superpowers:subagent-driven-development or superpowers:executing-plans to work the plan end to end, including tests. Never touches git — the agent may not commit, and the skill never offers to. Always runs in the current working directory / current branch — there is no worktree mode and no mode choice. The agent runs in a sandbox-equivalent that cannot install dependencies, use Docker or reliably run tests, so it hands those steps back to Claude via an IMPLEMENTATION_HANDOFF sentinel; Claude executes them (install, confirm tests are red, confirm green), reports the results into the same session and resumes it — this keeps the plan's TDD order intact. Only when everything is green does Claude finish and clean up all service artifacts; the code review is a separate step after implementation (the `check` stage of the task flow), not part of this skill. Invoke as `/sidecar-implement <plan-path>`."
---

# Sidecar Implement

FOR CLAUDE CODE ONLY. Hand a finished, approved implementation plan to a sidecar agent and let it write the code, instead of a Claude subagent or Claude itself doing it. The sidecar tool (`plugins/kit/tools/sidecar/`) owns the agent-process lifecycle and checkpoint/resume state; this skill launches it in the background, branches on the outcome, and — only on a clean completion — runs the one and only verification pass. Code review is not part of this skill: it is a separate step after implementation. Neither the sidecar nor the agent it spawns runs git commands that mutate state, and neither does this skill: unlike `doc-review`, there is no optional post-run commit prompt here, under any circumstance.

## Invocation

```
/sidecar-implement <plan-path>
/sidecar-implement <plan-path> --profile=local
/sidecar-implement <plan-path> --backend=codex
/sidecar-implement <plan-path> --status
/sidecar-implement <plan-path> --reset
```

- **`<plan-path>`** (required): path to the plan's markdown file, produced by `writing-plans` and already approved by the user. If missing, **stop immediately** and ask for it — never guess or default to "newest plan file in cwd."
- The sidecar agent always writes directly in the current working directory / current branch. There is no worktree mode and no flag to pick one; never ask the user where to run.
- **`--profile=<name>`** (optional): какой сайдкар-агент и какая в нём модель крутит имплементацию — имя профиля из `sidecar.profiles`. Перебивает конфиг; без него профиль разрешает сам тул, а если разрешить нечего — он вернёт `needs_choice`, см. «Выбор сайдкар-агента» ниже.
- **`--backend=codex|claude|opencode`** (optional): выбирает бэкенд напрямую вместо именованного профиля; используется вместе с `--save` при выборе из `needs_choice`.
- **`--save=project|local`** (optional): нужен **только** при выборе из `needs_choice` — пиши его вместе с `--profile`/`--backend`, когда пользователь согласился сохранить выбор (иначе хост сам правит конфиг). Тул допишет минимальные ключи в `.claude/dev-conventions.json` (`project`) или `.claude/dev-conventions.local.json` (`local`).
- **`--status`**: print sidecar state for this plan and stop — no agent call.
- **`--reset`**: archive prior state for this plan and start fresh on the next invocation.

## Sidecar CLI

Механика (spawn, session-id, дедлайн, ретраи, состояние, lock) — в туле `plugins/kit/tools/sidecar/`, скилл вызывает его по месту и ничего из этого не повторяет. Тул чистая сантехника: о находках не рассуждает и git не трогает (кроме read-only `rev-parse HEAD`).

```
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" implement status  <plan-path>
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" implement start   <plan-path> [--max-checkpoints=N] [--timeout=<minutes>] [--profile=<name>] [--backend=codex|claude|opencode] [--save=project|local] [--effort=medium] [--model=<name>]
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" implement resume  <plan-path> [--result-file=<path>] [--timeout=<minutes>]
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" implement finish  <plan-path> --reason=complete|blocked|checkpoint-cap|aborted
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" implement reset   <plan-path>
```

Скилл при загрузке печатает «Base directory for this skill: <path>», тул лежит по `<path>/../../tools/sidecar/cli/main.mts`. Использовать этот путь напрямую и всегда в двойных кавычках: запись allowlist матчится по команде буквально, кавычки включительно, — один и тот же кавыченный путь на всех подкомандах (`start`/`resume`/`finish`/`reset`/`status`), чтобы не плодить лишние permission prompts. Никакого `${CLAUDE_PLUGIN_ROOT}` (он часто пуст в Bash-сессии) и никакого поиска через `find ~/.claude ...` (сканирование вне проекта вызывает запрос подтверждения).

`start`/`resume` each print a single JSON line on stdout: `{checkpoint, message_path, state_dir, session_id, done, blocked, blocked_reason, handoff, handoff_reason, handoff_count, needs_resume, at_cap, max_checkpoints, agent}` (+ `saved_path` when `--save` was used). Parse it and act on `done`/`blocked`/`handoff`/`needs_resume` — see Step 2.

Любая ошибка — конверт `{"ok":false,"error":"…","hint":"…"}` в stdout и те же строки в stderr (`sidecar: …`, `hint: …`) с ненулевым exit code: читай `hint` (установить бинарь, залогиниться, расписать плейсхолдеры, путь до `.lock`) и поступай по нему. Режим и ограничения (песочница записи, persistence сессии) задаёт backend-адаптер; в этой скилле их не указывать.

`--result-file=<path>` (a file inside the working directory, ideally in `state_dir`) is how Claude gives the agent the outcome of a handoff, or sends failed verification back after `done: true`. It is **required** by `resume` when the last checkpoint ended in a handoff, and rejected after a plain timeout. The sidecar embeds the file's content (last 40 000 characters) in the resume prompt.

All state lands in `.sidecar-implement/<plan-slug>/` **in the working directory the sidecar was invoked from** (normally the repository root); the sidecar adds `.sidecar-implement/` to `.gitignore` on first init. On a clean `finish --reason=complete`, the sidecar deletes the whole `.sidecar-implement/<slug>/` directory itself (see Step 3); on `blocked`/`checkpoint-cap`/`aborted` it's left on disk for inspection.

## Выбор сайдкар-агента

Профиль выбирает, какой сайдкар-агент (`codex` | `claude` | `opencode`) и какая в нём модель пишет код; песочница записи, промпты, handoff-протокол и верификация одинаковы. Профиль разрешает сам тул — по merged-конфигу `.claude/dev-conventions.json` плюс `.claude/dev-conventions.local.json` (личный оверрайд, победляет по ключам рекурсивно). Эта скилл использует роль **`implement`**.

Цепочка профиля (сверху вниз): флаги `--profile`/`--backend` → `sidecar.implement.profile|agent` → `sidecar.profile` → не осталось ничего ⇒ `needs_choice`. Резервного фолбэка на старый блок `codex` нет — «дефолт codex» даёт кит-дефолт `sidecar.profile: "codex"`. Модель/effort/timeout/max-checkpoints: флаги → `sidecar.implement.*` (только для собственного default-профиля роли) → поля профиля → встроенные дефолты роли.

```json
{
  "sidecar": {
    "profile": "codex",
    "profiles": {
      "codex": { "agent": "codex" },
      "claude": { "agent": "claude", "model": "sonnet" },
      "opencode": { "agent": "opencode", "model": "anthropic/claude-…#high" },
      "local": {
        "agent": "codex",
        "model": "my-model",
        "provider": { "baseUrl": "https://llm.example.com/v1", "envKey": "LOCAL_LLM_API_KEY" }
      }
    },
    "implement": { "profile": "local", "effort": "medium" }
  }
}
```

Кит-дефолты (`setup.sh` и `kit:update-ai-dev-kit` пишут только отсутствующие ключи, никогда не перетирают твои и никогда не пишут секретов) — это `sidecar.profile: "codex"` и профили `codex` и `local`. `local` — твой OpenAI-совместимый сервер: `model` и `provider.baseUrl` приходят как `YOUR-…` плейсхолдеры, замени их (в проекте или в `.local`); сервер должен говорить по Responses API. Токен в файл не пишется: `envKey` называет только имя переменной, её значение экспортируется в шелле, который запускает тул. Пока плейсхолдеры на месте, профиль считается не настроенным и в `needs_choice` не предлагается. `claude` и `opencode` установщик не пишет: они built-in кандидаты, когда их бинарь резолвится, а закрепляются конфигом (`sidecar.implement.agent: "claude"`) или вопросом ниже.

Правила хоста (то, что решает этот скилл, а не тул):

- **Никогда не спрашивать, если конфиг что-то разрешил.** `start` вернул обычный JSON с полем `agent` — профиля не касаться, `--profile` не подставлять.
- **`needs_choice` спрашивает ровно один раз.** Если `start` напечатал `{"needs_choice":true,"candidates":[…]}` (exit 0), спросить через `AskUserQuestion`: по одному варианту на каждый `candidates` — описание = agent + model одной строкой, значения `envKey` никогда не печатать; вторым вопросом — «сохранить: проект / local / не сохранять». Перезапустить `start` с `--profile=<выбранный>` (или `--backend=…`) и, если выбрали сохранение, с `--save=project|local`.
- **На resume не спрашивать никогда.** Разрешённый профиль хранится в `state.json`, поздние чекпоинты используют его; поменять — только через `--reset`.
- **Прогоны, запущенные workflow-правилами, `needs_choice` не переспрашивают**: там это ошибка конфигурации — встать и сообщить разработчику, лечится конфигом (или кит-дефолтами), а не вопросом.
- Профиль `local` (и любой проксируемый бэкенд) может хуже следовать долгому handoff/sentinel-протоколу и надёжности tool-calling; начинай с маленького плана и убедись, что window сервера вмещает правила проекта плюс план.
- Проговаривай активный профиль (и модель/агента) при запуске и в финальном отчёте.

## Execution contract

### Step 0 — Preconditions

1. **Do not run an ad-hoc precondition command to check the backend binary's install/auth status** (e.g. `… --help`, redirected/piped variants, anything with `echo "exit:$?"`) — an invented one-off compound command doesn't match the fixed Bash allowlist and re-triggers a permission prompt every single run. Rely exclusively on the first sidecar call's own error surfacing (Step 2, sub-step 5): if `start`/`resume` fails, stderr carries a `hint` (auth, missing binary, unconfigured placeholders) — surface that to the user, follow it, and stop. Skip to sub-steps 2–3, then Step 1.
2. Resolve `<plan-path>` from the current directory and confirm it exists and is readable. Fail fast here if it doesn't.
3. **Profile — no question.** The profile is resolved by the tool at `start` (цепочка из «Выбор сайдкар-агента»); do not ask the user and do not pass `--profile` unless the user gave one. A resumed run keeps the profile stored in its state. Если разрешить нечего — тул вернёт `needs_choice` (см. «Выбор сайдкар-агента»); если профиль не настроен (`YOUR-…`) — `start` вернёт ошибку с `hint`: раскрой его и остановись.

### Step 1 — Working directory

The agent runs in the current working directory on the current branch. Use `run_cwd = process.cwd()` and `plan-path` unchanged, then go to Step 2.

### Step 2 — Launch and wait

1. If `.sidecar-implement/<slug>/state.json` doesn't exist yet for this plan, this is a fresh run: launch the sidecar's `start` command. Otherwise (resuming an interrupted prior run), launch `resume`.
2. Run the sidecar call via `Bash` with `run_in_background: true` — a full implementation pass can run for a long time (up to the per-checkpoint timeout, default 45 min, cap 120 min), and this must not block the conversation turn. Do not add a separate polling loop that re-checks `implement status` on a timer to *detect completion* — the background task's own completion notification (the sidecar process exiting) *is* the "the agent finished this checkpoint" signal — the sidecar call itself blocks until the backend run returns.
3. Tell the user: "Launching sidecar agent (profile=`<name>`, agent=`<agent>`, checkpoint `<N>`) in the background — this can take a while, I'll report back when it finishes a checkpoint."
4. When the background task completes, parse its stdout JSON line:
   - `done: true, blocked: false` → the run is cleanly finished. Go to Step 3.
   - `done: true, blocked: true` → the agent reported it's stuck. Go to Step 3b (no verification/review — nothing coherent to check against an admittedly-incomplete implementation).
   - `handoff: true` → the agent needs commands run that its sandbox cannot do. Go to Step 2b, then `resume` with `--result-file`.
   - `done: false, handoff: false` (`needs_resume: true`, no sentinel found — the normal shape of a mid-run timeout) → if `at_cap` is true, go to Step 3c (checkpoint-cap). Otherwise, launch `resume` (back to sub-step 1) and continue looping.
5. If the background task itself errored (non-zero exit, not just "no sentinel yet") — the sidecar's stderr carries a `hint` (auth, install, path to `.lock`). Surface it, follow the hint, and stop; don't auto-retry blindly on an error that isn't a plain timeout.

### Step 2b — Handoff: Claude does what the sandbox cannot

Why this exists: the agent's sandbox cannot install dependencies, reach Docker/testcontainers, or reliably run tests, and the project works by TDD (tests first, confirmed red, then implementation, confirmed green). The sidecar's prompt tells the agent to triage the plan up front and to return every such step to Claude through `IMPLEMENTATION_HANDOFF`, instead of skipping it or faking a result. The session stays warm — the agent is resumed, not restarted.

When the JSON says `handoff: true`:

1. Read the file at `message_path` — the "## Handoff requests" section lists numbered requests: the exact command, the expected outcome (`must FAIL because …`, `must PASS`, `install only`) and what to report back. Run them yourself in `run_cwd`, in order, with the narrowest commands the requests (or the repo's TDD loop commands in `CLAUDE.md`) give. Never run a project's full suite or e2e unless the request is explicitly that and the repo rules allow it.
2. **Judge each result against its expectation — do not just paste output.**
   - Install: confirm it exited 0; report the new/changed packages, not the whole log.
   - **Red check ("must FAIL")**: a test counts as red only if it fails **for the right reason** — an assertion about missing behavior, a "not a function / cannot find provider" caused by the implementation not existing yet. Failures from syntax errors, bad imports of already-existing modules, broken test config or a missing dependency are **not red**; report them as `WRONG-REASON RED`. A test that **passes** before the implementation exists is `UNEXPECTED GREEN` — report it by name.
   - **Green check ("must PASS")**: report pass counts; on failure give test names plus the first error lines and relevant stack frames, trimmed.
3. Write the report to `<state_dir>/handoff-<handoff_count>-result.md` (it lives in the service directory, so it is cleaned up with it). Format, one block per request: `### Request N — <command>`, `exit code`, `verdict: AS EXPECTED | NOT AS EXPECTED | WRONG-REASON RED | UNEXPECTED GREEN`, then the trimmed evidence. Keep it factual; do not add instructions about how to fix things.
4. Launch `resume <plan-path> --result-file=<that file>` in the background (Step 2, sub-step 2) and loop back to the branching in Step 2, sub-step 4.

Rules:
- Do the requested commands even if you suspect the agent could have run them itself — that is cheaper than a second diagnosis round.
- If a command cannot be run from this session either (Docker is down, no network), do not guess: stop, tell the user what is missing, leave the state as it is (`handoff-pending` survives; rerunning `/sidecar-implement` picks the handoff up again).
- Never edit the agent's code or tests yourself to make a handoff result come out as expected. The outcome is reported as it is; the agent fixes its own work.
- Handoff round-trips consume checkpoints (default cap 14, hard cap 20 — the tool fails `--max-checkpoints` above 20). The agent is instructed to batch: do everything it can across the whole plan, accumulate all blockers, and hand them off in one go (typically install + red for all tests, then green for everything). If the agent hands off after each small group instead, that is a deviation from its instructions — do the requests anyway, but mention it in the final report. A handoff that repeats the same failing request three times in a row is a stuck loop — stop and report it as such (Step 3c style) instead of resuming again.

### Step 3 — Post-completion: verification, cleanup (Claude only)

Only reached on `done: true, blocked: false`. **The sidecar state is not finished yet** — `finish` runs last, only after everything is green, because it deletes the service directory and with it the ability to send work back to the agent.

1. **Independently verify** — actually run the repo's build/lint/test commands yourself, in `run_cwd`. Do not trust the agent's self-report, nor even a green you reported to it earlier in a handoff: this is the final run over the finished tree. Prefer, in order: (a) the exact commands the plan's own "Testing strategy"/verification section names, if present — that's the authoritative source; (b) the target repository's own documented conventions (`package.json` scripts, `CLAUDE.md`, `Makefile`, etc.). Never hardcode one stack's commands — discover them per-repo. The repository's rule against running the full suite/e2e automatically still applies: run what the plan names and the affected specs, not everything.
2. **Anything red → back to the agent, not forward.** Write the failures (command, failing test names, first error lines, trimmed) to `<state_dir>/verification-<n>-result.md` and launch `resume <plan-path> --result-file=<that file>` — the agent fixes it in the same warm session. Then loop through Step 2 again and return here on the next `done: true`. Do not patch the agent's code yourself and do not call `finish` while anything is red. The same stuck-loop rule as in Step 2b applies (the same failure three times in a row → stop and report).
3. **Cleanup, once verification is green.** Call `finish --reason=complete`: the sidecar returns the run summary inline (`summary` field; keep it for the Step 4 report) and deletes the whole `.sidecar-implement/<slug>/` directory — state, checkpoint prompts/messages, handoff and verification result files. After that no agent artifacts remain, and the task is done for the agent.
4. **Plan-file cleanup is Claude's job, never the agent's.** The agent is instructed never to delete, rename, or move the plan file, even if the repository says to delete a plan file after implementation. If the target repository documents such a convention (check `CLAUDE.md`/`AGENTS.md`/`.claude/rules/**`), delete the plan file yourself now — it is the last step, after the green verification above, never while issues are outstanding.
5. Do not review the code here: the review is its own step after implementation. Report to the user per the format in Step 4.

### Step 3b — Blocked

The agent signaled `IMPLEMENTATION_BLOCKED: <reason>`. Call `finish --reason=blocked`. Report the reason to the user directly; skip verification and review entirely — there's nothing coherent to check against a run the agent itself says didn't finish. Tell the user they can resolve whatever's blocking it and re-invoke `/sidecar-implement <plan-path>` — the sidecar detects existing state and resumes automatically rather than starting over.

### Step 3c — Checkpoint cap hit

`max_checkpoints` reached (default 14) with no sentinel ever seen across any checkpoint. Call `finish --reason=checkpoint-cap`. Report this as a likely-stuck or looping session — point the user at `.sidecar-implement/<slug>/checkpoint-*-message.md` for inspection. Do not attempt verification or review; the implementation is, by definition, in an unknown/incomplete state.

### Step 4 — Final report to the user

On clean completion (Step 3), print a compact report:

```
sidecar-implement on <plan-path>: complete after N checkpoint(s) (profile <name>, agent <agent>/<model>).

Verification:
- build: <pass/fail, one line>
- lint: <pass/fail, one line>
- tests: <pass/fail, one line — counts if available>

TDD gates (via handoff): <N handoff(s); red confirmed for <groups/specs>, green confirmed — or "no handoffs needed">


Changes: <files changed count>, uncommitted.

Service files cleaned up (.sidecar-implement/<slug>/ removed).
```

**Never propose or perform a commit — this line must be absent from the report entirely, not merely answered "no."** This is a hard difference from `doc-review`, which offers an optional post-loop commit; this skill has no equivalent, ever, in any outcome.

## Important constraints

- **The sidecar agent writes files directly** — режим записи (workspace-write-эквивалент) и все ограничения задаёт backend-адаптер; ошибки — с `hint`, выполняй `hint`. This is the entire point of the skill, unlike `doc-review` where the agent is read-only and Claude applies every edit. There is no human-in-the-loop edit-approval step per file; the safety net here is the independent verification + review pass in Step 3, done once, after the fact.
- **The sandbox stays write-scoped and the session stays persistent** — режим задаёт backend-адаптер; полный доступ и отключение persistence не допускаются, иначе `resume` после таймаута или краша станет невозможен. Полномочия песочницы не указывать в этой скилле.
- **The agent never deletes the plan file, even if a repository convention says to delete it after implementation.** The initial and resume prompts both carry this as a hard constraint, overriding any such convention the agent reads in the target repo's own `CLAUDE.md`/`AGENTS.md`/rules. Deleting the plan file (if the target repo's conventions call for it) is Claude's own responsibility in Step 3, after verification and review both pass — never something the agent does mid-run or unprompted.
- **Git is off-limits to the sidecar agent, absolutely** — the initial prompt states this as a hard constraint that overrides the chosen superpowers skill's own instructions (e.g. `subagent-driven-development`'s implementer template normally says to commit after each task; the agent must skip that step here). Verify this wasn't violated as part of Step 3's review — if a review finds a commit was made anyway, flag it prominently to the user; that's an agent misbehavior, not something to quietly work around.
- **One agent call for the whole plan, not one per task-group.** Claude does not split the plan into task groups itself — the agent's own chosen superpowers skill (`subagent-driven-development` or `executing-plans`) handles that internally, invisibly to this skill. Resist the temptation to add task-splitting logic here; it duplicates what the agent already does and reintroduces the review-cadence complexity this design deliberately avoids.
- **No reviews in this skill.** The code review is a separate step after implementation, never inside the run. Handoffs (Step 2b) are command execution on the agent's behalf, not reviews: Claude runs, judges against the stated expectation and reports; it does not critique the code.
- **Handoffs are batched, not per-group.** The agent works on everything it can first, accumulates all blocked verifications, and only then hands them off in one request list. Once Claude unblocks them, the agent continues with everything now reachable, again until the next real blocker. Claude's side of this: execute the whole request list in one pass and report all results in one result file.
- **The sandbox boundary is a handoff, not a skip.** Dependency installs, Docker-backed suites, red/green confirmations and anything else the agent's sandbox cannot do are executed by Claude (Step 2b) and fed back into the same agent session. The agent must not write implementation for a unit before its tests were confirmed red for the right reason; Claude must not soften a `WRONG-REASON RED` or `UNEXPECTED GREEN` result into `AS EXPECTED`.
- **`finish` comes last.** It deletes the service directory, so it is called only after the final verification is green (Step 3). Before that, failures go back to the agent with `resume --result-file`.
- **State lives in the CWD, not the skill.** `.sidecar-implement/<slug>/` is written relative to wherever the sidecar was invoked from (the working directory).
- **`.gitignore` is managed by the sidecar.** It adds a `.sidecar-implement/` entry on first init and never otherwise touches `.gitignore`; on a clean `finish --reason=complete` the whole directory is deleted, so normally there's nothing left behind.
- **Service files are deleted after a clean completion, kept otherwise.** On `finish --reason=complete` the sidecar `rm -rf`s the whole `.sidecar-implement/<slug>/` directory (state.json, checkpoint prompts/messages/stdout, handoff/verification result files, `.lock`) after folding the summary into its JSON output. On `blocked`/`checkpoint-cap`/`aborted` the directory and `final-summary.md` are left on disk — Step 3b/3c point the user at those files for inspection, and a later `resume` needs `state.json` to still exist.
- Если бэкенда нет в PATH или он отвечает ошибкой авторизации, выполни `hint` из stderr тула и остановись.
