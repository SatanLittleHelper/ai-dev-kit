---
name: forgejo-pr-feedback
description: >-
  Use when the user wants to deal with review comments on their own Forgejo/Gitea pull request, or to look at
  someone else's PR by number (read-only overview) —
  «разбери замечания по PR 42», «что мне написали в ревью», «ответь на замечания», "address review comments",
  "triage feedback on my PR"; also a bare PR number («297», «#297») right after the `forgejo-pr-dashboard` table;
  also «разбери CI», «почему упал CI на PR», "fix failed checks". Reads the unanswered
  comments and the failed CI checks, gives an assessment of each (valid, todo, invalid, question, out of scope),
  proposes a fix (and a reply for every comment) and, when the PR has merge conflicts, merging the base branch into
  the PR branch and resolving them, gets the plan approved in Plannotator, then applies the approved
  fixes and posts the replies. For someone else's PR only shows an overview (description, status, CI, files, reviews,
  discussion) and changes nothing. By the state of the PR it offers to merge a ready PR, opens the review page of someone else's PR waiting for review, or goes through the comments of the user's own PR. After the work is done it re-checks the PR status and offers the current action; for the user's own PR waiting for review it gives a link to forward to colleagues. Never commits or pushes by itself.
---

# Forgejo PR Feedback

Turns review comments and CI failures on the user's own PR into an approved plan, then executes it: code fixes in the working tree and replies in the PR (CI failures get fixes only, no replies). Nothing is changed or posted before the plan is approved in Plannotator.

For someone else's PR there is nothing to fix or reply to: the skill only shows an overview of it (see «Overview») and changes nothing.

## Preconditions

Check these once, before the first CLI call. If one fails, tell the user in Russian what is missing and stop.

1. `node --version` is 24 or newer.
2. `FORGEJO_TOKEN` or `GITEA_TOKEN` is set in the terminal environment. Never ask for the token in chat, never print it, never pass it as an argument.
3. The `origin` remote points to a Forgejo/Gitea instance; otherwise ask for `--host`, `--owner`, `--repo` and pass them to every call.

## The CLI

`<base>` is the skill's base directory, shown as «Base directory for this skill» when this skill is loaded. The CLI lives in the same plugin (`<base>/../../tools/forgejo`), there is no copy in the skill. All commands print JSON to stdout:

```bash
node <base>/../../tools/forgejo/cli/main.mts whoami
node <base>/../../tools/forgejo/cli/main.mts pr route <N>
node <base>/../../tools/forgejo/cli/main.mts pr merge <N> [--method merge|squash|rebase] [--no-approval] [--confirm]
node <base>/../../tools/forgejo/cli/main.mts pr get <N>
node <base>/../../tools/forgejo/cli/main.mts pr feedback <N>
node <base>/../../tools/forgejo/cli/main.mts pr ci <N>
node <base>/../../tools/forgejo/cli/main.mts pr files <N>
node <base>/../../tools/forgejo/cli/main.mts pr reviews <N>
node <base>/../../tools/forgejo/cli/main.mts pr threads <N>
node <base>/../../tools/forgejo/cli/main.mts pr reply <N> --file <replies.json> [--confirm --digest <hash>]
```

`pr reply` without `--confirm` is a dry run: it validates the file and prints the readable text of every reply plus a `--digest`, posting nothing. `--confirm` is accepted only with that `--digest` (it changes if the file changes), so the dry run cannot be skipped. The same holds for `pr review`.

`pr merge` without `--confirm` is a dry run: it checks that the PR can be merged now and prints what would happen. `--no-approval` merges without the team's approval and with open dialogs; it works only for a repository administrator (the CLI checks the rights on the server and refuses otherwise), while conflicts, failed CI, requested changes and a parent PR in a stack still block it.

When the server refuses the merge only because the PR branch is behind the base branch (and there are no conflicts), `pr merge --confirm` force-merges by itself and prints `forced: "outdated"` — say in the report that the PR was behind and was force-merged. Do not update the branch and do not ask a second time. It needs a repository administrator and no protected file patterns in the branch protection; otherwise the command fails and says why.

## 1. Pick the PR and route it

1. Take the PR number from the user. No number → ask once.
2. `pr route <N>` prints `{ number, url, isOwn, scenario, status, ci, baseRef, stackParent, action, mergeableWithoutApproval, offerWithoutApproval }`. Branch by `action` and do not decide by yourself:

| `action` | What to do |
|---|---|
| `merge` | Ask with AskUserQuestion «Влить #<N> в `<baseRef>`?»; when `ci` is `pending`, say in the question that CI is still running. Yes → `pr merge <N> --confirm`, report the result, then «After the merge», then step 7; any other answer → stop. Never merge without the explicit yes. Exit code 3: do not retry, run `pr get <N>` and report the state. |
| `merge-blocked` | Tell that the PR is stacked on #`<stackParent>` and that one has to be merged first. Stop. |
| `open-review` | Open `<url>/files` in the browser (`open "<url>/files"` on macOS, otherwise print the link), say in one line what was opened. Stop. |
| `triage` | Own PR with comments, CI failure or conflict: continue with step 3 below and the steps 3–7 of this skill. |
| `overview` | Go to «Overview» below and stop there; steps 3–7 apply to `triage` only (the link of step 7 is the one thing «Overview» borrows). |

**Merge without approval (administrator only).** `mergeableWithoutApproval` says that the bypass is possible, `offerWithoutApproval` says that you may offer it yourself (only the user's own PR). When `action` is not `merge` and `offerWithoutApproval` is `true`, additionally offer the bypass. On someone else's PR never offer or mention it on your own initiative; use it there only when the user themselves asks to merge that PR and `mergeableWithoutApproval` is `true`. In both cases confirm first: ask with AskUserQuestion «Влить #<N> в `<baseRef>` без апрува команды?», and say in the question that there is no team approval and open dialogs are ignored (and that CI is still running, when `ci` is `pending`). Yes → `pr merge <N> --no-approval --confirm`, report the result, then «After the merge», then step 7; any other answer → continue with the normal action of the table. When `mergeableWithoutApproval` is `false` or missing (not an administrator, a conflict, failed CI, requested changes, a parent in the stack), the bypass is not available, even on request. Never use `--no-approval` without the explicit yes. Exit code 3: as for the normal merge.

Stacked PRs: once the parent PR is merged, Forgejo itself retargets the PRs stacked on it to `main` (the base branch). Never suggest or ask the user to change the base branch of such a PR, never call it an action for the user, and do not describe a leftover old `baseRef` as a problem: the status already says what is really left (for example open dialogs).

3. (`triage` only) Run `pr get <N>`. The current git branch must equal `headRef` of the PR, because the fixes are applied in this working tree. If it does not, run `git status --short`:
   - Working tree is clean → switch yourself (`git fetch origin <headRef>` first if the branch is not local, then `git checkout <headRef>`). Then check `git branch --show-current` equals `headRef`; if the switch failed, show the git error and go to the blocked case below.
   - Working tree has uncommitted changes (a diff), or the switch is blocked for another reason (the branch is checked out in another worktree, checkout error) → do not switch in place. Ask the user with AskUserQuestion whether to create a git worktree for `headRef` (e.g. `git worktree add ../<repo>-pr-<N> <headRef>`). Created → do all the following steps in the worktree directory. Declined → stop.

## 2. Read the comments

`pr get <N>` already told whether the PR has conflicts (`conflicted: true`). If it does, the plan gets one more item, «Конфликт» (see step 3 and step 5), even when there are no comments.

Run `pr ci <N>` too: it prints `{ "state", "failed" }` for the head commit, `failed` is the list of failed check names. `state: failure` → each failed check becomes a CI item of the plan (see step 3). `pending` → mention that CI is still running. `success` / `none` → no CI items.

`pr feedback <N>` returns an array of items. Empty, no failed checks and no conflict → answer «Замечаний нет» and stop. Empty but CI failed or the PR is conflicted → continue with those items only. An item has:

| Field | Meaning |
|---|---|
| `id` | stable id of the item |
| `kind` | `thread` (inline), `issue` (general comment), `review` (body of a review) |
| `threadId` | id to reply in the same thread; `null` for `issue` and `review` |
| `path`, `position` | place in the code; `null` for `issue` and `review` |
| `author`, `quote` | who wrote it; the quote contains the whole conversation of the thread |
| `stale` | the comment was left on an older commit than the current head: the code may have changed since |
| `disagree` | the user already answered in this thread before and the reviewer replied again |

## 3. Assess every item

For `thread` items read the code at `path` in the working tree (the branch is the PR head).

Gather the context first, the plan is built from it:

- the **whole comment** (for a thread, the whole conversation), not its first line;
- for `thread` items, 3–5 lines of the current file around `path:position` from the working tree, with the target line marked `→`; if the file is gone, note «файл удалён в этом PR»; if the code differs from what the comment saw (`stale`), show the current code and mark it «код изменился с момента комментария».

Give each item exactly one class:

| Class | Meaning | Reply |
|---|---|---|
| `valid` | the reviewer is right, we fix it | «Исправлено» + what was done |
| `todo` | right, but not blocking: goes to the backlog | «Вынесено в TODO» + why it is not blocking |
| `invalid` | the reviewer is wrong or it is already so | polite reasoning with a code reference |
| `question` | the comment asks something | the answer, or the clarifying question |
| `out-of-scope` | not related to this PR | why it is out of scope |

Rules:

- `stale: true` → first check whether the code at the place already changed as asked. Already fixed → class `valid` marked `fixed` (nothing to change, reply says where).
- `disagree: true` → read the whole `quote`; do not repeat the previous argument, answer the new point.
- Do not invent facts about the code: every assessment cites what you read (file and what is there).
- A proposed fix is concrete: the exact change (a short diff or the new code), not «fix it».

### CI items

The CLI gives only the names of failed checks, not their logs. Find out the cause yourself, do not guess:

1. Find what the check runs: the CI config in the repo (`.forgejo/workflows/`, `.gitea/workflows/`, `.github/workflows/` and similar) → the command of the failed job.
2. Run that command locally in the working tree (lint, tests, build; only if it is safe and has no side effects — no deploy, no publish). Read the real output. A command that cannot be run locally (needs secrets, special runner) → say so, and base the assessment only on what you can verify in the code; ask the user for the log if it is not enough.
3. Give the item one class:

| Class | Meaning | Action |
|---|---|---|
| `valid` | the failure is caused by this PR | a concrete fix |
| `flaky` | passes locally, looks like an infra/timing failure | «перезапустить CI», no code change |
| `out-of-scope` | fails the same way without this PR's changes (e.g. on the base branch) | why, no code change in this PR |

A CI item has no reply to post.

### Conflict item

`conflicted: true` → propose merging the base branch into the PR branch and resolving the conflicts (a merge, not a rebase: no history rewrite, no force push). Do not run anything yet; only prepare the proposal:

1. `git fetch origin <baseRef>`.
2. Find which files will conflict without touching the working tree: `git merge-tree --write-tree --name-only HEAD origin/<baseRef>` (exit code 1 lists the conflicted files). Read each file's conflicting hunks and say, per file, how you would resolve it (keep ours, keep theirs, or the combined code). Do not guess intent: when both sides changed the same logic, say that and ask the user in the plan.
3. The item has no reply to post. It is mandatory when `conflicted` is true; never skip it silently.

## 4. Plan and approval

Write the plan to `tmp/drafts/forgejo-pr-feedback-<N>.md` (absolute path, in Russian). The plan has three layers: a summary on top, groups by action, then one card per item. The reader must see what was written and what code it is about before reading your verdict.

### Layer 1. Summary

Starts the file. A header with counters and a table with one row per item:

```
# PR #<N> · <k> замечаний · <m> CI · конфликт
Правим код: <a> · Только ответ: <b> · Ничего не меняем: <c>

| # | Где | Кто | Класс | Что делаем |
|---|-----|-----|-------|------------|
| 1 | <path>:<line> | @<author> | valid | <the change in a few words> |
| 2 | <path or «общий»> | @<author> | question | ответить |
| CI | <check> | | valid | <the change in a few words> |
```

Leave out «· <m> CI» and «· конфликт» when there are none.

### Layer 2. Groups

Group the cards in this order, skip empty groups, each group is a `##` heading with the number of items:

1. `## Конфликт` — first, because the merge changes the code the comments refer to.
2. `## Правим код` — `valid`, and `todo` items the user asked to do now.
3. `## Только ответ` — `invalid`, `question`, `out-of-scope`, `todo` without a code change.
4. `## CI` — one card per failed check.

Inside a group keep the order of `pr feedback`.

### Layer 3. Cards

Comment and code first, the verdict after:

````markdown
### <n> · <path>:<line> · @<author> · `<class>`
> <the whole comment; for a thread the whole conversation, each reply as its own quote line with the author>

Код сейчас (`<path>:<from>-<to>`):
```<lang>
<3–5 lines around the place, the target line starts with →>
```
**Правка:**
```diff
<exact change>
```
**Почему:** <one line, cites what you read: file:line>
**Ответ:** <the reply text that will be posted>
````

Rules: «Правка» exists only for items with a code change; for `invalid`, `question`, `out-of-scope` the card is comment, code, «Почему», «Ответ». «Почему» is one line, not a paragraph.

### Special cases

- `stale`: mark «код изменился с момента комментария» under the heading and show the current code, not the line of the old commit. Already fixed → class `valid`, «Правка» is «не требуется», «Почему» says where it is fixed.
- File of `path` deleted: instead of the code block write «файл удалён в этом PR».
- `disagree`: the quote holds the whole thread, «Ответ» answers the new point only.
- `issue` and `review` items have no code: the card is heading `### <n> · общий комментарий · @<author> · <class>`, the quote, «Почему», «Ответ».
- CI card: heading `### CI · <check name> · \`<class>\``; instead of the quote «Что упало:» (the command that was run and the essence of its output), then «Правка» (or «перезапустить CI» for `flaky`) and «Почему». No «Ответ».
- Conflict card: heading `### Конфликт · <headRef> ← <baseRef>`; «Файлы:» the conflicted files; «Решение:» per file what to keep and why; «Предложение:» влить `origin/<baseRef>` в `<headRef>` и решить конфликты. No «Ответ».

Open it for approval with the `plannotator-annotate` skill (tool `plannotator` with `action: "annotate"`, the absolute path as `target` and **`gate: true`** if available — without `gate: true` there is no Approve button; otherwise `plannotator annotate <absolute path> --gate --json` in the background). Wait for the final decision; an empty output or a polling timeout is not a result.

- `annotated` → apply the annotations to the same file (same path) and open it again. An annotation «Looks good» on an item means: do it as proposed.
- `approved` → go to step 5. Notes attached to an approval are guidance, not a request for another review.
- `dismissed` → stop, change nothing.
- «no feedback» / any answer without `approved`, `annotated` or `dismissed` → this is **not** approval (usually it was opened without `gate: true`). Reopen with `gate: true` / `--gate`; apply nothing until `approved`.

## 5. Apply the approved fixes

If the conflict item is approved, do it first. Before merging check that `git branch --show-current` equals `headRef` (in the worktree if one was created in step 1.3); if not, repeat the switch from step 1.3 and never merge into another branch. Then `git merge --no-commit --no-ff origin/<baseRef>`, resolve the conflicted files as approved, `git add` them, check that no markers are left (`git diff --check`, grep for `<<<<<<<`). Leave the merge uncommitted (`MERGE_HEAD` stays); the user commits it. Then apply the other items on top of the merged code. Resolution that differs from the plan, or a file the plan did not list → stop and ask.

Make the changes of items with `valid` (comments and CI items; and the `todo` items the user asked to do) in the working tree. Do not touch anything outside the approved plan. Show a short summary of the changes. **Do not commit or push** (this includes the merge commit): ask the user separately and follow the project's own rules for commits. Step 7 (with the dashboard) always follows, also when the only approved item was the conflict one and step 6 has nothing to post: the merge is left uncommitted and unpushed, so the dashboard still shows the server state (`конфликт`); say that right after the table.

## 6. Post the replies

1. Write `tmp/drafts/forgejo-pr-feedback-<N>-replies.json`: an array of `{ "threadId", "body" }` for `thread` items; for `issue` and `review` items omit `threadId` and add `"quote"` with the first line of the comment. One reply per approved item, text from the plan.
2. Dry run: `pr reply <N> --file <path>` prints the ready-to-show text of every reply and the `--digest`. Whenever you propose to post a comment or reply to the PR, put the **full text of every comment right in the chat message** (copy it from the dry-run output): per reply the place (`path:line` or «общий») and the exact text as a quote block, not shortened, not «см. план/документ». The user must not have to look for the text in the Plannotator plan, in `tmp/drafts/` or in the CLI output. Then ask for confirmation with AskUserQuestion.
3. Confirmed → run the same command with `--confirm --digest <hash from the dry run>`. A changed file means a new dry run and a new showing of the text.
4. Exit code 3 means the post may or may not have gone through: do **not** retry. Run `pr threads <N>`, check which replies are already there and report it to the user.
5. Delete the files in `tmp/drafts/` created by this skill, then step 7.

## After the merge

Runs only after `pr merge <N> --confirm` exited with code 0 and printed `merged: true` — a separate command, never chained to the merge with `;` and never run when the merge failed or was only a dry run. The CLI refuses to start without `--stack-open`, which exists only in that output. Runs after every successful `pr merge <N> --confirm`, wherever it was offered (the table of step 1 or of step 7), before step 7. It moves the Jira task to «Тестирование» and hands it to the tester: for a bug (by the issue type on the card) that is the **reporter** of the issue, for every other type `jira.testerEmail`. When the PR was one of a stack of PRs of the same task, the move happens only after the last one is merged: the CLI decides, not you. It never blocks the merge and never undoes it. All the logic (issue key, issue type, assignee, the move) lives in the `jira` CLI; this section only runs it and reports.

1. `pr get <N>` → `headRef` and `title`; `stackOpen` is the array from the `pr merge --confirm` output (open PRs of the stack above the merged one that belong to the same Jira task; PRs of other tasks in the stack are already left out by the CLI, so pass the array as is), joined with commas, e.g. `43,44`; an empty array → pass `--stack-open ""` (the flag is mandatory).
2. Run (quote the title for the shell as one argument):
   ```bash
   node <base>/../../tools/jira/cli/main.mts after-merge --head-ref <headRef> --title "<title>" --stack-open <stackOpen>
   ```
   It obeys `jira.dryRun`. stdout is one JSON line; branch by `result`:

| `result` | What to do |
|---|---|
| `skipped`, `reason: no-jira` | The project does not use Jira. Say nothing, go to step 7. |
| `skipped`, `reason: stack-open` | Say «<key>: в стеке ещё открыты #<open через запятую>, перевод в «Тестирование» после слияния последнего», go to step 7. Do not move the task. |
| `skipped`, `reason: no-key` | Say «В PR нет ключа задачи Jira, перевод в «Тестирование» пропущен», go to step 7. |
| `needs-tester-email` | Ask once with AskUserQuestion «Email тестировщика, которого назначить исполнителем?» with the option «Без смены исполнителя». An email → run the same command again with `--tester-email <email>` (the CLI saves it as `jira.testerEmail`). «Без смены исполнителя» → run it again with `--no-assignee`. |
| `done`, `status: transitioned` or `already-in-testing` | Say «<key> → «Тестирование»» and, when the JSON has `assignee`, «исполнитель <assignee>». |
| `done` with `isBug: true`, `status: transitioned` or `already-in-testing` | First check `pr files <N>`: if every changed file is a test (frontend e2e/unit specs and their fixtures/helpers — no production code), the PR fixes nothing functional for a manual re-check, so **do not offer a comment for the tester** — go to step 7. Otherwise, after the line above, offer a comment for the tester: «что исправлено, как проверить, с какой сборки перепроверять», written from the PR description and diff. Show its **full text in the chat** and post it only after the user confirms (`jira comment <key> --body-file <file>`). |
| `done`, `status: dry-run` | Say that the move was only checked; ask with AskUserQuestion whether to repeat it with `--no-dry-run`; yes → run it again with that flag. |

3. Non-zero exit code → show stderr and say that the PR is merged but Jira is not updated. Ask with AskUserQuestion whether to retry; yes → run the same command again (repeating is safe: when the status has already changed, it only assigns). When stderr says the assignee was not set or the reporter was not found (a bug), ask whom to assign and rerun with `--tester-email <email>` (for a bug it is used once and not saved) or `--no-assignee`. Exit code 2 means the Jira session expired: tell the user to run `node <base>/../../tools/jira/cli/main.mts login`.

## 7. What next

Run it after step 5 or 6 (including a resolved merge conflict, even though the merge is not committed yet), and after any other completed work (including a merge). The state of the PR changed: after the replies are posted the PR leaves `есть замечания`, so the earlier action is no longer the right one.

1. Run `pr route <N>` again (changes nothing).
2. Check the local state: `git status --short` and `git log origin/<headRef>..HEAD` (in the worktree if one was used). `pr route` sees only the server, so unpushed work must be reported before the status is trusted.
3. Run `pr threads <N>` and collect the threads with `resolved: false`, whoever left them (a person or a review bot). Forgejo has no public API to resolve a conversation, so this skill never resolves threads, not its own answered ones nor a bot's: replying is as far as it goes. Unresolved threads block the merge, so they are reported (see «Unresolved dialogs» below).
4. Branch by the new `status` and `action`:

| New state | What to do |
|---|---|
| `ждём ревью` (own PR) | Output the **copy-ready link** (see below). When there are uncommitted or unpushed changes, say first «Ревьюеры пока не видят правки: они не запушены» and leave the push to the user, following the project's rules. Never commit or push yourself |
| `есть замечания`, `конфликт`, `упал CI` | Say what is left in one or two lines and ask with AskUserQuestion «Продолжить разбор?»; yes → back to step 2 |
| `закройте диалоги` | Follow «Unresolved dialogs» below: list the open dialogs and the link of the PR; nothing else to do until the user closes them |
| `готов к слиянию` (`action: merge`) | Offer the merge exactly as in the table of step 1 |
| `action: merge-blocked` | Say that #`<stackParent>` has to be merged first |
| anything else | One line with the status |

### Unresolved dialogs

Applies when the PR is open and step 7.3 found unresolved threads, in any of the states above. Before the table's answer say, in Russian: «Для дальнейшей работы нужно закрыть все диалоги вручную (в Forgejo нельзя сделать это через API): <k> шт.», then list them as `<path>:<line> — @<author>` (a general comment has no place, write «общий»), and end with the link of the PR in the form of the next section, so the user can open it and press «Resolve». When a state needs a merge («готов к слиянию»), still offer the merge only after the dialogs are closed: tell that `pr merge` will refuse while any are open.

### Copy-ready link

Whenever the status of the user's own PR is `ждём ревью` (after step 7 and in «Overview» alike), the last line of the answer is the link in a form that can be forwarded to colleagues as is:

```
[#<N> <title>](<url>)
```

Nothing after that line.

## Overview

Read-only; used for the `overview` action (any PR that has nothing to merge, review or fix right now). Run `pr ci <N>`, `pr files <N>`, `pr reviews <N>`, `pr threads <N>` (the `pr get` result is already there). Answer in Russian, skipping empty sections:

1. Header: `[#<N> <title>](<url>)` · `<author>` · `<headRef> → <baseRef>`.
2. State: `открыт` / `влит` (`merged`) / `закрыт`; ` · конфликт` when `conflicted`; CI ✅ `success`, ❌ `failure` (+ names from `failed`), ⏳ `pending`, — `none`.
3. Description: `body` as given; empty → «Описания нет».
4. Files: count and the list (over 20 → first 20 and «и ещё N»).
5. Reviews: `<author> — <approved ✅ | changes 🔴 | comment 💬 | pending ⏳>` and a short quote of `body`; skip dismissed.
6. Discussion: unresolved threads (`<path>:<line> — <author>: <first line of the last comment>`), the number of resolved ones, then general comments.

No plan, no Plannotator, no fixes, no replies, no recommendations. The one exception is the copy-ready link of step 7: when the PR is the user's own and its `status` is `ждём ревью`, finish with that link.

## Errors

A non-zero exit code means the CLI printed a Russian message to stderr. Show it as is and stop. Do not switch to `curl`, `gh` or other tools.

| Exit code | Meaning |
|---|---|
| 1 | Request failed (network, HTTP error, no token) |
| 2 | Invalid input or usage — fix the file or the command and run again |
| 3 | Posting status is unknown — see step 6.4 |
