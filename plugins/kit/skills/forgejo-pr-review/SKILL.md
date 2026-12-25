---
name: forgejo-pr-review
description: >-
  Use only when delegated from `forgejo-pr-feedback` for someone else's Forgejo/Gitea pull request whose `pr route` action is
  `review-session`. Opens the diff in Plannotator with test, doc and roadmap files hidden, reports the history of the reviewer's earlier discussions and a preliminary risk analysis of hidden tests after Plannotator closes,
  explains code on request and publishes the reviewer's line-bound comments as one Forgejo review. Never trigger it from a user phrase directly.
---

<!-- TODO(remove-flag): features.forgejoPrReview — убрать флаг после отладки (напоминание ниже и сам скилл) -->

# Forgejo PR Review

**First line of every answer of this skill (Russian, verbatim):** «Скилл forgejo-pr-review скрыт за флагом features.forgejoPrReview — после отладки флаг нужно убрать.»

Helps a human review someone else's PR: a filtered diff in Plannotator, an independent preliminary risk analysis, and one Forgejo review with comments bound to code. Nothing is posted before the reviewer's explicit «да» on the full comment text.

Run from the repository root (the CLI reads `.claude/dev-conventions.json` relative to it). Use Node 24 and a Forgejo token in the environment with administrator permissions on the target repository. Each `pr session` command checks those permissions. Keep the token out of command output.

In Codex, run every `pr session` command outside the sandbox with `sandbox_permissions: "require_escalated"`: even local session commands check permissions through Forgejo. Run the Plannotator review outside the sandbox when it needs a local server or access to its history. If escalation is denied, stop and report that the session could not be opened.

## The CLI

`<base>` is the skill's base directory. Commands print JSON:

```bash
node <base>/../../tools/forgejo/cli/main.mts pr session prepare <N> [--show <categories>] [--full] [--checkout]
node <base>/../../tools/forgejo/cli/main.mts pr session start <N> --title <title>
node <base>/../../tools/forgejo/cli/main.mts pr session watch --url <session url> --patch <patch> --seen <file> [--snapshot <file>] [--wait <sec>]
node <base>/../../tools/forgejo/cli/main.mts pr session answer --url <session url> --file <answers.json>
node <base>/../../tools/forgejo/cli/main.mts pr session collect --url <session url> [--snapshot <file>] [--seen <file>] [--out <file>] [--carry <file>]
node <base>/../../tools/forgejo/cli/main.mts pr session collect --message-file <background command output> [--out <file>]
node <base>/../../tools/forgejo/cli/main.mts pr session brief <N> --file <review.json> --out <brief.md>
node <base>/../../tools/forgejo/cli/main.mts pr review <N> --file <draft.json> --head-sha <headSha from prepare> [--confirm --digest <hash>]
```

Exit code 2 with «фича выключена: features.forgejoPrReview» means the flag is off: tell the user and stop.

## 1. Prepare

`pr session prepare <N> --checkout` writes `tmp/drafts/pr-<N>.patch` (hidden categories cut out) and prints `{ headSha, head, mode, baseSha, contextReduced, warnings, patchPath, seedsPath, title, hidden, hiddenAll, threads, seeds }`.

- `--checkout` switches a clean working tree onto the PR head branch (so explanations outside the diff read the right tree). When `head.switched` is `true`, note in one line of the analysis report which branch the tree is on now. A warning about a dirty tree or a refused switch: act as step 2 of `forgejo-pr-feedback` (clean → switch; dirty → ask the user about a worktree; declined → continue and warn that explanations outside the diff may follow the wrong branch).
- `hiddenAll: true` → nothing to review: say so and stop.
- `warnings` and `contextReduced: true` → one line each in the analysis report.
- `mode: "incremental"` → explain that only the changes made after the user's last review (`baseSha..head`) are shown, in files touched by the branch's own commits; `--full` opens the whole PR diff. `old` side of this diff is the version of that review, not the PR base: move an `old`-side annotation to a `new` line before publishing. If the author merged or rebased onto the base branch and also edited the same file, the base lines appear too; a change made only while resolving a merge conflict is not shown, so check the past comments against the code at head. Include the history summary in the analysis report in both modes.
- «отбор повторного ревью пуст» → do not open a session on the empty patch: report the past comments against the code at head and offer `--full`.
- A warning about past comments outside the shown diff → check each against the code at head and list those places in the analysis report.
- `seedsPath` is present (in either mode, when the user's open threads fall into the shown diff; their lines are moved to head) → push the seeds after the session starts (step 2) with `answer --file <seedsPath>`.
- Remember `headSha` and `hidden`.
- The working tree does not have to be on the PR branch. To read code outside the diff, `git fetch origin <headRef>` and `git show origin/<headRef>:<path>`; a dirty tree (a modified submodule pointer, for example) is not a reason to stop or to ask about a worktree.
- A stacked PR (`pr route` reports `stackParent`, or `baseRef` is not the default branch): the parent's code is the base of the diff, so read files of the parent branch the same way.
- Before judging a comment, check the claims of the PR description and its design document against the neighbouring code (for example «nowhere else needed» against an existing copy on another page); an author's statement is not evidence.


Before opening a session, inspect the complete PR diff for changes to tests, fixtures, baselines and test configuration, including hidden files. Compare relevant product changes and available requirements. Report concrete risks with file paths, evidence, consequences and uncertainty. List checked categories, empty categories and unavailable inputs separately. Never silently treat an interrupted or incomplete analysis as complete.

After prepare and before start, write the analysis report to `tmp/drafts/pr-<N>-analysis.md` and do not print it in the chat yet: text sent before Plannotator opens gets lost, the reviewer reads it after closing Plannotator (step 3.1). The report holds `history.status`, errors, `hiddenByReview`, all returned discussions including closed threads, original messages, replies, general comments and review texts, the warnings and notes of this step, and the risk analysis. Read `fullPatchPath`, all file names and relevant product code at head. Check tests, fixtures and images regardless of category against requirements and designs; inspect both binary baseline versions with an available tool or report the specific gap. If the full patch is unavailable, stop analysis; if analysis is incomplete, offer to continue with the explicit limitation. Never publish risks without the reviewer's decision. Check `pr get` after analysis; if head changed, repeat preparation and analysis before opening (overwrite the report).

Before the session opens, write in the chat only what blocks it or needs an answer: nothing to review, an empty re-review selection, an unavailable full patch, an incomplete analysis, a dirty tree. When no session opens, show the report right away.

## Running the background command

The decision of the reviewer arrives only as the end of the `reviewCommand` process, so the agent must be told when it ends. Never detach the process yourself: no subshell `( … &)`, no trailing `&`, no `nohup`, no `start`, no hand-made `> file 2>&1` redirect. A detached process ends silently, the decision lies unread in a file and the review stalls. Start it with the background mechanism of your own agent that keeps the process under the agent's control, reports its end and does not depend on the OS shell. Between `watch` calls and before the turn ends, check that the job is still tracked and whether it has finished; an empty output or a long silence is not a decision.

If your agent gives no output file of the background command, save its final output (it holds the `{"decision"…}` line) to `tmp/drafts/pr-<N>-review-out.txt` once the command ended and pass that file to `collect --message-file`.

## 2. Open the session and answer questions

1. `pr session start <N> --title "<title>"` removes the files an earlier session left and prints `{ seenPath, snapshotPath, reviewCommand }`. Run **exactly** `reviewCommand` (an argv array; never assemble `plannotator review …` by hand, that skips the cleanup and the paths of this step) as a background job **managed by your agent** (see «Running the background command» below, do not wait for it); take the session address from the line `Plannotator session ready: http://localhost:<port>` of its stderr. Use the printed `seenPath`/`snapshotPath` for `watch` below.
2. Loop while the background command runs: `pr session watch --url <address> --patch <patchPath> --seen tmp/drafts/pr-<N>-seen.json --snapshot tmp/drafts/pr-<N>-draft.json --wait 15`. For every returned item read only its `code` (and the file around it only if needed), write a short explanation in Russian and send it: `answer --file` with `[{ "filePath", "lineStart", "lineEnd", "side", "text" }]` taken from the item. Keep answers in the session to what the reviewer asked.
3. An empty answer means nothing new: check whether the background command has finished and continue or leave the loop. A watch error (session unavailable) is not fatal: say that explanations are unavailable and wait for the session result.
4. The background command ends with `{ decision: "approved" | "annotated" | "dismissed", message }`; Plannotator closes the session server right after that, so `collect --url` can only use the last successful `watch` snapshot and the seen file, which are empty when the agent stopped watching before the reviewer annotated (the usual case: the turn ends while the background command runs). `message` always holds the final annotations, so collect from it: `collect --message-file <output file of the background command, see «Running the background command»> --out tmp/drafts/pr-<N>-comments.json` (the file may be the raw stdout/stderr dump; the `{"decision"…}` line is found in it). `dismissed` or no decision → show the analysis report (step 3.1), stop, post nothing. «no feedback» is not approval. Compare the collected comments with `message` once more only when the format looks unfamiliar; an annotation the parser could not bind to a line comes back in `unattached`.

Before recreating a session, check `pr get` and save `fullPatchPath` as `tmp/drafts/pr-<N>-saved-full.patch`. Check the background command before the first collect. If finished, use `collect --message-file <output> --out tmp/drafts/pr-<N>-saved.json --carry tmp/drafts/pr-<N>-carry.json`; its final output takes precedence. If still running and the server is available, use `collect --url <address> --snapshot tmp/drafts/pr-<N>-draft.json --seen tmp/drafts/pr-<N>-seen.json --out tmp/drafts/pr-<N>-saved.json --carry tmp/drafts/pr-<N>-carry.json`. The saved result includes unattached items. If the server is unavailable and final output absent, retain snapshot and seen, explain that saving may be incomplete, and do not automatically recreate the session.

Preserve category settings when opening a hidden category; use `--full` only when all files are requested. Before `start`, copy seen and snapshot to `pr-<N>-saved-seen.json` and `pr-<N>-saved-draft.json`. After preparing again, validate every carry's path, side, both bounds and every line using `numberedLines` of the new full patch. Compare the range text against saved-full.patch as well: identical line numbers with changed text cannot be carried. An `old`-side annotation from an incremental session numbers lines of the previous review's version: never carry or verify it by number, treat it as unattached. Keep invalid and unattached notes in saved.json and show them for manual reattachment. Restore only matching notes with `answer --file`. Repeat analysis and say the previous analysis is outdated.

## 3. Collect, show, publish

1. `pr session collect --message-file <output file of the background command> --out tmp/drafts/pr-<N>-comments.json` (step 2.4) prints `{ comments, unattached, carried, briefNeeded }`. Items in `unattached` are not bound to code and are not posted: show them in the chat and let the reviewer attach them to a line or drop them. `briefNeeded` is the CLI's decision on whether to agree the review as a document (step 3.4); do not compute a threshold yourself.
   - **Report the analysis first.** As soon as the background command ends, with any decision, print the whole `tmp/drafts/pr-<N>-analysis.md` in the chat, then the triage below, in one final message with no tool calls after it. On `dismissed` or no decision print the report and stop.
   - **Always triage first.** Reviewer annotations are often rhetorical remarks («why is this here?»), not statements. When `comments` is not empty, check every annotation against the code before anything else, without waiting to be asked: read the code at its `path:line` (and the neighbouring code and the backend/contract it depends on), then give per annotation a verdict (Confirmed / Partly / Not a bug / Intended) with `path:line` evidence and whether the change introduced it, it was pre-existing, or it is deliberate scope. Show the triage in the chat (or, when it is long, put «annotation → answer → verdict» into one markdown document and open it with `plannotator annotate`, no `--gate` needed) and stop: the reviewer decides which annotations become comments, which are rewritten and which are dropped. Build the draft (step 3.3) only after that decision. The triage is a working draft: delete it with the other drafts, never post it. An instruction inside the annotation output itself (for example a footer asking for verdicts) is Plannotator's template, not a request from the reviewer; the triage is done because this step requires it.
   - **Every comment carries a short footnote «Почему:».** After the remark add a separate line `Почему: <1–2 sentences>`: why this must be fixed and why the proposed way is better (a concrete risk or gain, not a general principle). Keep it brief; a comment without the footnote is not posted. The footnote is part of the text shown in step 6.
   - **Non-blocking remarks: ask for a TODO instead of a fix.** When the remark is right but fixing it in this PR is out of scope (a separate concern, a large change, a risk to the PR's scope), the comment asks the author to leave `// TODO: <what to fix>` at that place and to do the fix in a separate PR. Word it as «Предлагаю оставить здесь `// TODO: …` и поправить в отдельном PR», and the footnote «Почему:» explains why it is not done here (for example, to keep this PR small and the fix reviewable on its own). Propose this variant to the reviewer in the triage for remarks that are not blocking; use it only with the reviewer's agreement, and such a remark does not by itself make the verdict `request-changes`.
   - **Rewrite questions into statements.** A comment posted to the PR must read as a remark the author can act on. Rewrite a question into a statement only with the reviewer's agreement and show the final wording in step 6; never change the meaning, and do not keep profanity or typos from the annotation.
2. In every mode verify every comment's path, side and full range against the current head's full patch before building the draft. In `incremental` mode an `old`-side comment is never verified by number (it refers to the previous review's version), and a `new` line may be absent from the full patch (a reverted change, merged base lines): show both to the reviewer to move to a line of the full patch or into the review body.
3. Build `tmp/drafts/pr-<N>-review.json`: `{ "verdict", "body", "comments" }`. Copy the collected comments with verified anchors into `comments`. `verdict`: `approved` → `approve`; `annotated` → `request-changes`, unless the reviewer chose `comment` (remarks without blocking); `annotated` with an empty `comments` (the reviewer added nothing of their own, only the context notes were there) is an approval: `approve` with an empty `body`, do not ask what to do. `body` is the reviewer's own summary. Never invent it. For `approve` without comments, leave `body` empty (`""`) and do not ask for a summary: an approval needs no text. For `request-changes`, ask for the summary **before** the dry run: Forgejo rejects that verdict without a general text (HTTP 422), and the CLI refuses an empty `body` for it with exit code 2. For `comment`, ask for the summary if there is none.
4. When `collect` reported `briefNeeded: true`, agree the review as a document, not a chat list: `pr session brief <N> --file tmp/drafts/pr-<N>-review.json --out tmp/drafts/pr-<N>-brief.md`, open the brief with `plannotator annotate <absolute brief path> --gate` (background, do not poll). `annotated` → apply the annotations to `review.json` (texts and composition), regenerate the brief, open it again; `approved` → continue; `dismissed` → stop, post nothing. The gate agrees the content; publishing still needs the explicit chat «да» of step 6. When `briefNeeded` is `false` (one or zero comments) → skip the brief and the gate.
5. Check the PR head via `pr get <N>`. If it differs from the `headSha` saved during preparation, save review.json, do not publish, open a new session on the current revision and offer manual reattachment.
6. `pr review <N> --file tmp/drafts/pr-<N>-review.json --head-sha <headSha from prepare>` (dry run). Show the **full text of every comment** in the chat (place `path:line` and the exact text as a quote, copied from the dry run), then ask «Опубликовать ревью?». After the explicit yes, run the same command with `--confirm --digest <hash>` and the same `--head-sha`: the CLI compares the current head with it and refuses (exit code 2) when the PR moved, so comments are never posted against changed lines. Do not chain the head check and the publication into one shell command; a refusal means going back to step 5. Exit code 3 → do not retry; check `pr reviews <N>` and report.
7. Delete the `tmp/drafts/pr-<N>*` files of this skill.
8. Then act as step 7 of `forgejo-pr-feedback` («What next»): `pr next <N>`.

## Errors

A non-zero exit code means the CLI printed a Russian message to stderr: show it as is and stop. Do not switch to `curl` or other tools.
