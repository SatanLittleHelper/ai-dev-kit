# Creating the issue in Jira

## Creating the issue in Jira

CLI: `node <base>/../../tools/jira/cli/main.mts <command>`, where `<base>` is this skill's «Base directory for this skill» (the tool lives in the same plugin, there is no copy in the skill). It reads `.claude/dev-conventions.json` of the current project: `jira.baseUrl` (required), `jira.defaultIssueType`, `jira.dryRun` and `ticketPrefix` as the Jira project key. If `jira.baseUrl` is missing, ask the user for it once and save it under `jira.baseUrl`; never invent it.

The browser profile with the user's Jira session lives in `~/.config/ai-dev-kit/jira/<host>/` and is shared by all projects of this developer. Nothing from it is committed.

1. **Check the session:** `node <base>/../../tools/jira/cli/main.mts status`. Exit code `2` means the user must sign in once: tell them to run `! node <base>/../../tools/jira/cli/main.mts login` (it installs `playwright-core` on first use and opens Chrome; they sign in via SSO/2FA and close the window), then repeat `status`.
2. **Ask before creating.** Creating an issue is visible to other people and cannot be undone by the CLI. Ask «Создать задачу в Jira сейчас?» and run `create` only after an explicit yes. Never create automatically after approval.
3. **Split the approved draft:** `node <base>/../../tools/jira/cli/main.mts draft split tmp/drafts/<issue-slug>.md` writes `<issue-slug>.title.txt` (title) and `<issue-slug>.body.txt` (body, Jira Wiki Markup) next to the draft and prints their paths as JSON. Do not cut the fenced blocks by hand.
4. **Create:**
   `node <base>/../../tools/jira/cli/main.mts create --title-file tmp/drafts/<issue-slug>.title.txt --body-file tmp/drafts/<issue-slug>.body.txt [--type <тип>] [--assignee me|<логин>] [--parent <KEY-N>] [--sprint "<имя>"] [--project <код>]`
   Pass optional flags only when the user named the value — except `--assignee`, which depends on the context of the call (see «Assignee by context» below). stdout is one line `{"key","url"}`; show the user the key and the link.
**Assignee by context.** Decide who the issue is assigned to from the situation the skill was called in, before running `create`:

- **Work on one concrete task** (the user is about to implement it, or is describing the work they are doing now: a bug found while working, a follow-up, «заведи задачу на то, что делаем») → add `--assignee me`, unless the user named another assignee (then pass that login) or said not to assign.
- **Batch creation from a roadmap** (the issues are checkpoints of a roadmap, drafted several at a time, the `roadmap` skill or `references/writing.md` is in play) → do NOT pass `--assignee`: the issues stay unassigned until someone picks them up. Pass it only if the user explicitly named an assignee.
- **Unclear which of the two it is** → ask once together with the confirmation of step 2.

When the task is later taken into work, `flow next` on the `in-progress` stage assigns the session owner itself (`transition --assignee-self`), so unassigned roadmap issues need no manual assignee.

5. **Exit codes:** `0` created; `1` configuration or usage error or markup validation failed (`create` checks title and markup; read stderr, fix the input); `2` sign in required; `3` a field value was not found in Jira (the issue was NOT created: name the field and ask for another value); `4` the browser profile is busy with another run (wait and retry); `5` the state after pressing Create is unknown — **do not retry**, ask the user to check Jira for the issue before doing anything else.
6. Delete the `*.title.txt` and `*.body.txt` temporary files from the `draft split` output after a successful run.

**Dry run for debugging the scenario.** Add `--dry-run` to `create`: Chrome opens with a visible window, the form is filled in front of the user, Create is not pressed and nothing is saved; the command ends when the user closes the window and prints `{"dryRun":true,…}`. Use it when checking the CLI against a real project (or after a Jira update); never use it as a substitute for the explicit confirmation in step 2. `jira.dryRun: true` in `.claude/dev-conventions.json` makes every `create` a dry run by default (stderr says so); `--no-dry-run` overrides it for one real creation, and the command-line flag always wins over the setting. With `jira.dryRun` on, ask for the explicit «да» of step 2 and only then add `--no-dry-run`.

## Roadmap batches

From the repository root, use the same Jira CLI as above. Gather the existing parent key (any issue type for which Jira permits subtasks), project and exact subtask type. Run `draft split` on each approved draft, using a distinct output directory. Include one draft per selected roadmap step whose ticket is `TBD`. Example manifest:

```json
{"id":"release-1","roadmap":"release","project":"ACD","type":"Подзадача","parent":"ACD-42","items":[{"step":"A1","titleFile":"tmp/drafts/a1/title.txt","bodyFile":"tmp/drafts/a1/body.txt"}]}
```

1. Run `batch inspect --manifest <file>`. This checks the form and parent without submitting. If the exact type is unavailable, show the available options, let the user choose, and repeat inspection. The CLI can also open the subtask form on the parent card.
2. Show the returned texts in order with their step IDs, Jira instance, project, type, parent, and fingerprint. Ask once whether to create that exact batch. Draft approval alone permits no submission. On confirmation, run `batch create --manifest <file> --confirm <fingerprint>`. If `jira.dryRun` is enabled, use `--no-dry-run` only after that confirmation.
3. Before the first subtask, `create`/`resume` moves the parent to «В работе» if it is still in an initial status (an issue already in progress is left alone). A failed transition does not cancel creation; it appears in the `warnings` of the report. On the `parent-action` route the key is read from the parent's subtask list after submit; if the new subtask cannot be identified there, the step becomes `unknown` and the message names the title and the parent for a manual check in Jira. Inspect the result with `batch status <id>`. The CLI saves each returned key, verifies the child's parent and updates both roadmap files. For an unreadable child or a failed local write, use `batch resume <id>` to verify the existing key and complete the write. The original snapshots cover the remaining queued steps; pass `--no-dry-run` when the project default enables `jira.dryRun` and submission should continue.
4. For an unknown outcome, check Jira first. Record a found issue with `batch reconcile <id> <step> --key <KEY>`. If absence is positively confirmed, record it with `batch reconcile <id> <step> --absent`. To retry or change the remaining items, inspect a manifest for all remaining steps with the same batch ID, show its new fingerprint and exact contents, get one fresh confirmation, then run `batch resume <id> --manifest <file> --confirm <fingerprint>`. `reconcile --key` and `--absent` only record the step's result and never create issues; the remaining queue continues only with `batch resume`. Pass `--no-dry-run` to `resume` if `jira.dryRun` is enabled and submission should continue.
