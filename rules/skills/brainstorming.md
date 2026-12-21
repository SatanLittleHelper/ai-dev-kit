# Brainstorming Conventions

**Required sub-skill:** invoke `superpowers:brainstorming`; it owns the design process. This file adds repository-specific activation, approval, and artifact rules. Approval runs through Plannotator without native Plan Mode: `rules/skills/document-approval.md`.

## Trigger and flow

Use this for ideas, new behavior, architecture, or any request equivalent to «давай подумаем» / “let's think about this”. Explore project context, ask one question at a time, compare 2–3 approaches, present the design, and get approval before implementation.

Inside a task the next document starts by the flow's stage order (`task-flow`). Outside a task, after design approval continue with `rules/skills/writing-test-plans.md` when the change touches test-worthy layers, otherwise `rules/skills/writing-plans.md`; do not invoke `superpowers:writing-plans` directly. Do not implement before the design is agreed when the task requires an architectural choice.

## Approval and artifacts

- Inside a task the draft path and the target path come from `flow next` and the approval is run by `flow submit` / `flow wait` (submit also runs the mandatory `--type=design` sidecar review before the first show unless `documents.skipDocReview.spec` is `true`; after the user's annotations **or once the review has converged** it does not re-run until `approved` — `flow` opens the re-show directly; with `documents.skipPlannotator.spec` it saves without showing). Outside a task draft in `tmp/drafts/<topic>-design.md`, run the mandatory design review per `rules/skills/document-approval.md` → «Автоматическое ревью перед показом» (`--type=design`) before the first show, iterate user feedback with the user without a new agent review until `approved` (offer a re-review only after it), approve per `rules/skills/document-approval.md` and save to `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md` only after `approved`. Clarifying questions go through `AskUserQuestion` or plain text; Plan Mode is not used.
- If a plan follows, delete the temporary design spec unless the user asks to keep it.
- If the user explicitly requests visual annotation, save the current design and use the annotation UI; otherwise use text.
- **Write the design spec in Russian** — see `rules/base/workflow-and-misc.md` → "Documentation Language". Applies even inside the draft, not only the saved file; only code blocks/identifiers stay as-is.

## Формат спеки для маршрута parallel

Спека содержит раздел `## Требования` с нумерованным списком: `flow` сопоставляет номера с разделами `## R<N> · …` тест-плана и со строками `**Требования:** R<N>` плана реализации (`flow parallel`, `rules/skills/writing-plans.md` → «Маршрут parallel»).

## Каждое содержание живёт в одном документе

Спека описывает требования, решения и критерии успеха без полного кода тестов. Код тестов и команды относятся к плану реализации, поведение тестов — к тест-плану. Внутри задачи `flow validate` блокирует копии от 8 строк и 400 символов, совпадающие с документами предыдущих стадий; обоснованное исключение — парные строки `<!-- duplicate-check:ignore причина -->` и `<!-- duplicate-check:end -->`.

## Legacy and compatibility

Do not design compatibility, migration or a transition period without the user's decision. When the design touches something uncontrolled consumers may read, read `rules/base/no-legacy.md`, ask the user as it says, write each decision at once to `tmp/flow/<task id>/compat.md` (`tmp/compat.md` outside a flow), then copy the decisions into a «Совместимость» section of the spec. Inside a task `flow next` repeats this requirement.

## Common Mistakes

| Mistake | Fix |
|---|---|
| Implementing before design approval | Finish brainstorming and approval first |
| Calling `EnterPlanMode` | Not used: approve via `rules/skills/document-approval.md` |
| Saving the spec early | Keep the draft in `tmp/drafts/` until `approved` |
| Combining approval cycles | Use one draft file per artifact |
| Writing the spec in English (or the request's language) | Write it in Russian — the document itself, not just trigger phrases |
