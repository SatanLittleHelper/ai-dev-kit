---
name: doc-review
description: "Automated sidecar review loop (backend agent from dev-conventions: codex | claude | opencode; a host subagent when none is installed) for design proposals and implementation plans. Warms a single sidecar agent session across iterations, applies edits directly to the doc without touching git, and converges on `VERDICT NO_MAJOR_ISSUES`. Git is only touched if the user opts in (pre-flight warning + optional single post-loop commit). Invoke as `/doc-review <doc-path> [focus]`."
---

# Doc Review Loop

FOR CLAUDE CODE ONLY. Automate the iterative review workflow for markdown design docs and implementation plans. The sidecar tool owns the sidecar agent session lifecycle and state; this skill drives the loop, classifies findings, edits the doc, and handles the two optional git touch-points (pre-flight warn, post-loop single commit). The sidecar itself never runs git commands that mutate state.

## Личные настройки пользователя

Этот скилл использует только его владелец, правила ниже действуют во всех проектах.

- **Когда запускать.** На просьбу «посмотреть план», «сделать ревью плана», «проверить план» или любую аналогичную формулировку всегда запускать `/doc-review <путь-к-файлу>`. Не читать файл вручную и не давать ревью в чате.
- **Git-шаги пропускать.** При ручном запуске пропускать Step 0 (pre-flight: предложение закоммитить грязный файл) и Step 4 (post-loop: предложение закоммитить правки). Сразу переходить к Step 1 (Initialize), завершать на Step 3 (Finalize). Git в этом процессе не используется.
- **Путь к sidecar-скрипту.** Скилл при загрузке печатает «Base directory for this skill: <path>», тул лежит по `<path>/../../tools/sidecar/cli/main.mts`. Использовать этот путь напрямую и всегда в двойных кавычках (`node "<path>/../../tools/sidecar/cli/main.mts" review …`): запись allowlist матчится по команде буквально, кавычки включительно, — один и тот же кавыченный путь на всех подкомандах, чтобы не плодить лишние permission prompts. Никакого `${CLAUDE_PLUGIN_ROOT}` и никакого поиска через `find ~/.claude ...` (сканирование вне проекта вызывает запрос подтверждения).
- **Отчёты** `iter-N-report.md`, `state.json`, `final-summary.md` лежат в `<корень проекта>/.doc-review/<slug>/` и читаются обычным `Read`. Папка в `.gitignore`, чистить перед коммитом не нужно.

## Invocation

```
/doc-review <doc-path> [focus phrase...]
/doc-review --type=plan|design|test-plan <doc-path>
/doc-review --profile=<name> <doc-path>
/doc-review --max=N <doc-path>
/doc-review --timeout=<minutes> <doc-path>
/doc-review --resume <doc-path>       # default behavior when state already exists
/doc-review --reset <doc-path>        # archive prior loop and start fresh
/doc-review --status <doc-path>       # print state.json and exit, no iteration
```

- **`<doc-path>`** (required): path to the markdown file. If missing, **stop immediately** and ask the user to provide it — never guess.
- **`--type=<plan|design|test-plan>`** (optional): selects the review lens. Auto-detects from path when omitted — `*-tests.md` / `*-test-plan.md` are treated as test-plan; common conventions like `/plans/` as plan; `/design-docs/`, `/design/`, `/proposals/` as design; fallback is plan. Pass explicitly when the project uses different conventions or when the heuristic is likely wrong for this doc.
- **`--profile=<name>`** (optional): which sidecar agent runs the review — a profile name from `sidecar.profiles` (`codex`, `claude`, `opencode`, `local`, or a custom one). Overrides the config; when omitted the tool resolves the profile itself, and if nothing resolves it returns `needs_choice` (see the «Выбор сайдкар-агента» section below).
- **`--max=N`** (optional): hard iteration cap. Default **6**. Maximum **10**. Sidecar refuses further iterations past the cap.
- **`--timeout=<minutes>`** (optional): per-iteration timeout of the sidecar agent. Default **20**. Max **60**. Bump when reviewing dense plans.
- **Remaining text** (optional): focus comment passed to every iteration (e.g., "pay attention to error handling around retries").

## Review lens: design doc, implementation plan, test plan

The three doc types get meaningfully different prompts:

- **Design doc** (principles, UX, architecture): review lens is **coherence and cross-doc referential integrity**. The sidecar agent verifies citations against the docs they point at, checks that illustrated flows map cleanly to the named decisions, and flags unacknowledged trade-offs, blurry scope boundaries, and over-specification that leaks code-level detail belonging in a plan.
- **Implementation plan** (concrete work for a coding agent): review lens is **claim accuracy against the actual code**. The sidecar agent opens the source files the plan names and verifies every function / type / column / config reference; checks step ordering and commit boundaries; validates the testing strategy against whatever testing conventions the project encodes; and flags ambiguities a fresh coding agent would resolve wrong.
- **Test plan** (Stage A of the kit's two-stage planning: behavior cases per spec requirement, no code): review lens is the six-point test-plan check — spec coverage (every requirement has an `## R*` heading with cases or `Не покрываем`), layers per the project's testing rules, branches the spec defines, tautology (would the case pass with `return mockResult`), behavior not implementation, testing anti-patterns. "Major" problems map to `critical`/`high`; wording and ordering are `medium`/`low` and never block. Pass the inputs the sidecar agent needs through `--focus`: path to the approved design spec, to the project's `testing.md` / `test-execution-policy.md` and to `testing-anti-patterns.md`. From round 2 the sidecar agent only **verifies the fixes** and may raise new major findings only on changed text; findings the author rejected with a reason are accepted unless the reason is factually wrong — so in `record-iteration --note` always list what was fixed **and** every rejected finding with its reason: for this type the note is passed to the sidecar agent in the next round.

If a doc doesn't fit cleanly into any bucket, pass `--type` explicitly to pick the lens you want.

All state and reports land in `.doc-review/<doc-slug>/` **in the working directory where Claude Code is running** (not in the plugin/skill directory). The sidecar adds `.doc-review/` to `.gitignore` on first run if not present.

## Выбор сайдкар-агента

Профиль выбирает, какой сайдкар-агент (`codex` | `claude` | `opencode`) и какая в нём модель крутит ревью; промпты, петля и то, кто правит документ, одинаковы. Профиль разрешает сам тул — по merged-конфигу `.claude/dev-conventions.json` плюс `.claude/dev-conventions.local.json` (личный оверрайд, победляет по ключам рекурсивно). Эта скилл использует роль **`review`**.

Цепочка профиля (сверху вниз): флаги `--profile`/`--backend` → `sidecar.review.profile|agent` → `sidecar.profile` → не осталось ничего ⇒ `needs_choice`. Резервного фолбэка на старый блок `codex` нет — «дефолт codex» даёт кит-дефолт `sidecar.profile: "codex"`. Модель/effort/timeout: флаги → `sidecar.review.*` (только для собственного default-профиля роли) → поля профиля → встроенные дефолты роли.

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
    "review": { "profile": "codex", "model": "gpt-5.6-terra", "timeoutMin": 20 }
  }
}
```

Кит-дефолты (`setup.sh` и `kit:update-ai-dev-kit` пишут только отсутствующие ключи, никогда не перетирают твои и никогда не пишут секретов) — это `sidecar.profile: "codex"` и профили `codex` и `local`. `local` — твой OpenAI-совместимый сервер: `model` и `provider.baseUrl` приходят как `YOUR-…` плейсхолдеры, замени их (в проекте или в `.local`); сервер должен говорить по Responses API. Токен в файл не пишется: `envKey` называет только имя переменной, её значение экспортируется в шелле, который запускает тул. Пока плейсхолдеры на месте, профиль считается не настроенным и в `needs_choice` не предлагается. `claude` и `opencode` установщик не пишет: они built-in кандидаты, когда их бинарь резолвится, а закрепляются конфигом (`sidecar.review.agent: "claude"`) или вопросом ниже.

Правила хоста (то, что решает этот скилл, а не тул):

- **Никогда не спрашивать, если конфиг что-то разрешил.** `next` вернул обычный JSON с полем `agent` — профиля не касаться, `--profile` не подставлять.
- **`needs_choice` спрашивает ровно один раз.** Если `next` напечатал `{"needs_choice":true,"candidates":[…]}` (exit 0), спросить через `AskUserQuestion`: по одному варианту на каждый `candidates` — описание = agent + model одной строкой, значения `envKey` никогда не печатать; вторым вопросом — «сохранить: проект / local / не сохранять». Перезапустить `next` с `--profile=<выбранный>` и, если выбрали сохранение, с `--save=project|local` — тул сам допишет минимальные ключи в нужный файл.
- **На resume не спрашивать никогда.** Разрешённый профиль хранится в `state.json`, поздние итерации используют его; поменять — только через `--reset`.
- **Прогоны, запущенные workflow-правилами (`flow submit`), `needs_choice` не переспрашивают**: там это ошибка конфигурации — встать и сообщить разработчику, лечится конфигом (или кит-дефолтами), а не вопросом.
- Профиль `local` (и любой проксируемый бэкенд) может быть слабее в проверке плановых утверждений по коду и в точной строке `VERDICT:`. Репорт без разбираемой строки `VERDICT:` никогда не считается сошедшимся: `next` в рамках одного вызова делает до 2 авто-ретраев (follow-up «continue» и повтор при stream-ошибке; видно в поле `auto_retries`). Если вердикта всё ещё нет — `verdict: null`, это failed iteration: документ по такому репорту не править, сменить модель/профиль через `--reset` и `--profile=…`.

## Ревьюер — субагент хоста

Если не установлен ни один CLI или выбран `sidecar.review.agent: "subagent"` (`--profile=subagent`), `next` вместо вердикта печатает задание: `{"handoff":true,"agent":"subagent","iter":N,"prompt_path":"…","report_path":"…"}`. Пути — от рабочей директории, откуда запущен тул.

1. Запусти субагента только на чтение. Задача для него — прочитать `prompt_path` и выполнить его.
2. Дождись ответа и сохрани его в `report_path` дословно: без сокращений, правок и своего вердикта.
3. Повтори ту же команду `next` с теми же аргументами. Дальше всё как обычно: 2b–2h. `review wait` здесь не нужен: задания с `id` нет.

Новое задание на ту же итерацию означает, что в отчёте не было строки `VERDICT:` или документ изменился: запусти нового субагента и пиши в новый `report_path`. Каждый промпт самодостаточен, продолжать прошлого субагента не нужно. Сам документ вместо субагента не ревьюй; если субагентов нет, сообщи, что ревью недоступно, и остановись.

## Git discipline

- **The sidecar NEVER touches git.** No stage, no commit, no diff, no show. The review loop is a pure sequence of doc edits.
- Git is touched **only at two optional user-consented points**, both driven by this skill via plain Bash `git` calls:
  1. **Pre-flight (Step 0):** if `<doc-path>` has uncommitted changes going into the review, warn the user and offer to commit them first — so the review's edits can be cleanly reviewed as a separate diff at the end.
  2. **Post-loop (Step 4):** after the loop exits, ask the user whether to stage and commit the accumulated doc edits as a single commit.
- If the user declines either prompt, the skill proceeds without touching git. The doc ends the loop with whatever uncommitted edits the review applied — the user reviews and commits on their own time.
- If the working directory is not a git repo, both prompts are skipped silently.

## Sidecar CLI

Механика (spawn, session-id, дедлайн, ретраи, состояние, lock) — в туле `plugins/kit/tools/sidecar/`, скилл вызывает его по месту и ничего из этого не повторяет. Он чистая сантехника: о находках не рассуждает (это работа скилла) и git не трогает.

```
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" review status            <doc-path>
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" review next              <doc-path> [--type=…] [--max=N] [--timeout=<minutes>] [--profile=<name>] [--backend=codex|claude|opencode] [--save=project|local] [--effort=…] [--model=…] [--focus=…] [--background] [--agent=<host>]
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" review record-iteration  <doc-path> --note="<one-line summary>" [--no-changes]
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" review finish            <doc-path> --reason=converged|cap-hit|aborted
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" review reset             <doc-path>
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" review wait              <doc-path> [--timeout=<minutes>] [--id=<id>]
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" review usage             <doc-path>
```

`next` печатает одной JSON-строкой те же поля, что и раньше — `{iter, report_path, status_path, converged, blocking_count, total_count, verdict}` — плюс `agent` (какой бэкенд реально крутит петлю). Разбирай его и действуй по `verdict` / `converged`. Если профиль разрешить не из чего — вместо этого печатается `{"needs_choice":true,"candidates":[…]}` и exit 0, см. «Выбор сайдкар-агента».

Любая ошибка — конверт `{"ok":false,"error":"…","hint":"…"}` в stdout и те же строки в stderr (`sidecar: …`, `hint: …`) с ненулевым exit code: читай `hint` (установить бинарь, залогиниться, расписать плейсхолдеры, путь до `.lock`) и поступай по нему.

## Execution contract

### Step 0 — Pre-flight git check

Before invoking the sidecar for iteration 1 (skip entirely on resume — pre-flight was handled on the original run):

1. If not inside a git repo (`git rev-parse --is-inside-work-tree` fails), skip this step silently.
2. Otherwise, run `git status --porcelain -- <doc-path>`. If the output is empty, skip.
3. If the doc is dirty (staged or unstaged changes), tell the user:
   > `<doc-path>` has uncommitted changes. Committing them first keeps the review's edits reviewable as a separate diff. Options: `yes` (I commit them now), `no` (proceed with them included — review edits will mix with your existing changes), `abort`.
4. On `yes`: stage only `<doc-path>`, commit with message `pre-doc-review: save existing edits to <doc-slug>` + Claude co-author footer. Confirm the SHA to the user, then proceed.
5. On `no`: proceed.
6. On `abort`: stop; do not initialize the loop.

If other unrelated paths are dirty in the working tree, ignore them — this step cares only about `<doc-path>`.

### Step 1 — Initialize

1. If invoked with `--status`, run `node "<...>/tools/sidecar/cli/main.mts" review status <doc-path>`, print the JSON, **stop**.
2. If invoked with `--reset`, run `... review reset <doc-path>` first, then proceed with a fresh loop (re-run Step 0).
3. Announce to the user: "Starting `/doc-review` on `<doc-path>` — max=N iterations, focus=`<focus or 'none'>`. State and reports: `.doc-review/<doc-slug>/`."
4. If state.json already exists for this doc and `--reset` was not used, announce "Resuming from iteration `<last-completed + 1>`." Skip Step 0.

### Step 2 — Review loop

Repeat until a stop condition fires. For each iteration:

#### 2a. Call the sidecar to run the sidecar agent

```
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" review next <doc-path> [--max=N] [--focus="..."]
```

- Iteration 1: the sidecar запускает выбранного сайдкар-агента свежей сессией (через его адаптер — флаг в туле, не здесь) and captures the session id from the JSONL event stream.
- Iteration N>1: the sidecar возобновляет ту же сессию того же агента (warm context) and reuses it, пересылая followup-промпт. The followup prompt tells the sidecar agent the doc was revised and to re-read it with fresh eyes — it uses its warm-context memory of the prior version to spot what changed. No diffs or snapshots are fed in.

Run the sidecar call via `Bash` with `run_in_background: true` — a single iteration can run for a while (up to the per-iteration timeout, default 20 min, cap 60 min), and this must not block the conversation turn. The background task's own completion notification (the sidecar process exiting) *is* the "this iteration finished" signal — do not add a separate polling loop that re-checks `review status` on a timer to detect completion. A `Monitor` tailing the iteration's own progress log for live visibility (below) is a different thing and is fine — it never substitutes for this completion signal, it just adds interim narration on top of it.

Tell the user: "Iteration N — sidecar agent `agent` running in the background (warm context, session `<id-prefix>`)…" — бери `agent` из JSON ответа `next`.

**Optionally, for live visibility while the sidecar agent works** — this is purely cosmetic and never replaces the completion signal above: start a separate `Monitor` (not another `Bash run_in_background`) that tails that iteration's own progress log, `.doc-review/<slug>/iter-N-stdout.jsonl`, filtered into one readable line per event. `iter-N-stdout.jsonl` содержит события выбранного бэкенда; jq-фильтр ниже — для codex-формата; для других бэкендов Monitor опционален:

```
tail -f -n 0 ".doc-review/<slug>/iter-N-stdout.jsonl" | jq -c --unbuffered '
  if .type=="item.completed" and .item.type=="agent_message" then "MSG: " + .item.text
  elif .type=="item.completed" and .item.type=="command_execution" then "CMD done (exit " + (.item.exit_code|tostring) + "): " + .item.command
  elif .type=="item.started" and .item.type=="command_execution" then "CMD start: " + .item.command
  elif .type=="item.completed" and .item.type=="file_change" then "FILES changed: " + ([.item.changes[].path] | join(", "))
  else empty end' -r 2>/dev/null
```

Use `Monitor` (not `Bash`) here specifically because it is built for "one notification per line, indefinitely" — a plain `Bash run_in_background` only yields a single notification on process exit, which is already spoken for by the sidecar call itself. Stop the tail with `TaskStop` once that iteration's sidecar call completes: the sidecar deletes and recreates `iter-N-stdout.jsonl` fresh at the start of every iteration, so a stale tail from iteration `N` left running would either go silent or (worse) pick up the new file's unrelated events under the old iteration's label. Start a fresh `Monitor` against `iter-(N+1)-stdout.jsonl` for the next iteration.

Timeout per iteration is 20 minutes (override with `--timeout=<minutes>`, hard cap 60). On timeout the sidecar leaves `pending_iter` set and the session resumable — re-run `next` to retry.

#### 2b. Read the report

Open `.doc-review/<slug>/iter-N-report.md`. It contains the full review of the sidecar agent followed by a single `VERDICT:` line (`NO_MAJOR_ISSUES` or `ISSUES_REMAIN`). The sidecar already parsed the verdict and reported it in the JSON stdout — trust that for loop control, but read the report for the findings.

#### 2c. Classify findings

For each finding in the report:

- **Blocking**: `critical` or `high` severity — logical errors, incorrect file/API references, missing steps, architectural issues, dangerous ambiguity.
- **Nit**: `medium` or `low` severity — wording tweaks, style preferences, optional enhancements. Default to **skip**; note them in the per-iteration report for the user.

#### 2d. Validation discipline (lightweight)

For each blocking finding:

- Read only the **affected sections of the doc itself** to confirm the finding makes sense.
- Spot-check **one or two source-code references** only if a finding looks self-contradictory, names a surprising path/function, or contradicts your prior knowledge of the code.
- Trust the rest — the sidecar agent was run with `medium` effort and the rigorous prompt. Exhaustively re-verifying every finding is the credit-burning anti-pattern this skill is meant to avoid.

If a finding is clearly wrong (e.g., names a function that doesn't exist and the recommendation depends on it existing), **reject** it and record the one-line reason.

#### 2e. Apply fixes

- One `Edit` per finding, scoped to the flagged section.
- Do **not** expand scope, refactor unrelated sections, or rewrite the doc from scratch.
- Preserve the doc's existing format and structure.

#### 2f. Record the iteration

```
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" review record-iteration <doc-path> --note="<2-line summary of what changed this round>"
```

The sidecar writes `iter-N-applied.md` with the note and appends the note to `state.iter_notes`. **No staging, no commit, no git interaction.**

If you made **no edits** this round (every finding was a nit or rejected), pass `--no-changes` (and optionally a `--note="..."` describing why). The sidecar records that no edits happened — the next iteration's prompt will reflect this.

Keep notes tight and user-facing — they get printed verbatim in the final report.

#### 2g. Report inline to the user

One compact line:

> Iteration N: M findings → A applied, S skipped (nits), R rejected (reason). Verdict: `NO_MAJOR_ISSUES` | `ISSUES_REMAIN`.

#### 2h. Iterate or stop

- If the sidecar reported `converged: true` → go to Step 3 with reason `converged`.
- If `iter >= max` → go to Step 3 with reason `cap-hit`.
- Else → back to 2a.

### Step 3 — Finalize sidecar state

```
node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" review finish <doc-path> --reason=converged|cap-hit|aborted
```

The sidecar writes `.doc-review/<slug>/final-summary.md` aggregating: doc path, iterations run, terminal reason, per-iteration applied notes, last sidecar agent verdict, any remaining medium/low findings worth considering.

### Step 4 — Report to the user and offer commit

Print a compact report to chat in this shape (adapt to actual findings; keep it tight):

```
Doc review on <doc-path>: <status> after N/M iterations.

Per-iteration findings:
- iter 1: <one-line summary of blocking findings>.
- iter 2: <one-line summary>.
- ...
- iter N: <one-line summary OR "clean — VERDICT: NO_MAJOR_ISSUES">.

Edits applied:
- iter 1: <note from record-iteration>.
- iter 2: <note>.
- ...

Full reports: <final-summary-path>
```

Keep each line to one sentence. The user reads this to quickly sanity-check whether anything went off the rails — do **not** include raw severity counts, quotes of the sidecar agent, or long excerpts.

Then, if inside a git repo and the doc has unstaged edits (`git status --porcelain -- <doc-path>` non-empty), ask:

> Doc review made edits across N iterations, currently uncommitted. Commit as a single commit? Options: `yes` (stage and commit `<doc-path>` only, message: `doc-review: <terminal-reason> after N iterations (<doc-slug>)`), `no` (leave uncommitted for you to review/stage manually).

- On `yes`: `git add -- <doc-path>`, `git commit -m "<message with Claude co-author footer>"`, confirm SHA to user.
- On `no`: print the exact command the user can run themselves and stop.

If not a git repo, or the doc has no unstaged edits (e.g., the loop made zero changes), skip the commit prompt.

**Do NOT begin implementation.** The terminal state is "doc is ready for your review."

## Stop conditions (any one triggers terminal state)

- The sidecar agent returns `VERDICT: NO_MAJOR_ISSUES`.
- `iter == max` (default 6).
- Sidecar reports an unrecoverable error after one retry (e.g., auth of the selected backend is dead, disk full).
- User Ctrl-C — state survives, next `/doc-review <same-path>` resumes from the last completed iteration without re-running it.

## Important constraints

- **The sidecar agent never edits the doc.** Он запускается в read-only режиме адаптером (для codex — `-s read-only`; для claude — settings-deny; opencode — без `--auto`). All edits happen via Claude Code's `Edit` tool — the human-in-the-loop safety net against hallucination.
- **Sidecar never touches git.** Git is only touched via explicit Bash calls in Step 0 and Step 4, with user consent each time.
- **Never rewrite the doc from scratch.** Each iteration makes targeted, validated fixes to flagged sections only.
- **Never begin implementation** after the loop. The output is an improved doc.
- **Always verify** a blocking finding before applying it if the recommendation names a surprising path/function or contradicts your prior knowledge — but do not exhaustively second-guess every finding.
- **State lives in the CWD, not the skill.** `.doc-review/<slug>/` is written relative to the working directory Claude Code was launched in. The sidecar refuses to write outside CWD.
- Если бэкенда нет в PATH или он отвечает ошибкой авторизации, выполни hint из stderr тула и остановись.

Для фонового режима выполните `review next <doc> --background --agent=<host>`. Если ответ — задание с `handoff: true`, действуйте по разделу «Ревьюер — субагент хоста». Если в ответе есть `id`, выполните `review wait <doc>` и ожидайте тот же процесс с максимально доступным интервалом до 60 секунд. При `pending` повторяйте `wait` с тем же идентификатором через `--id=<id>`. Результат можно прочитать повторно. Локальная диагностика расхода дочерних запусков доступна через `review usage <doc>`.
