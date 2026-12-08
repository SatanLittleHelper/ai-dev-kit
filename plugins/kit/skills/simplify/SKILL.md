---
name: simplify
description: Use when the work is implemented and the changes need a simplification and reuse pass before review — "упрости изменения", "проверь на переиспользование", "simplify the changes", or when the task-flow stage `simplify` is reached in an agent that has no native /simplify (Codex, opencode). In Claude Code run the native /simplify instead. Fixes findings silently, saves a short summary to a file, never commits.
---

# Simplify

## Overview

A stand-in for agents without a built-in simplification command. One pass over the changes of the current task: simplification, reuse, efficiency. Findings are fixed on the spot with no report to the user; only a short summary is saved to a file. Review for correctness is not part of this skill: it is a separate step (`superpowers:requesting-code-review`).

## Input

- Optional argument: the path of the summary file. Default: `tmp/simplify/report.md` (create the folder; `tmp/` is not committed).
- Scope: run `node <base>/../../tools/changes/cli/main.mts scope`, where `<base>` is this skill's «Base directory for this skill». Pass `--base <ref>` only when you know the branch was created from another branch (a stack).
  - `files` is the scope; read their diff against `base` (an untracked file, status `?`, is read whole).
  - `empty: true`: write `emptySummary` as the summary and stop.
  - `reason` present (base not determined): copy it into the summary.
  - `conventions` lists the `CLAUDE.md` / `AGENTS.md` files that apply to the changes.

## The pass

Read the whole diff and the code around it, then fix directly, in the files, whatever fits one of these:

- **Reuse:** a new helper, type, constant or component duplicates one that already exists in the repository — use the existing one (search before concluding it does not exist).
- **Simplification:** needless branches, parameters, wrappers, intermediate variables, dead code and speculative options added by this change; names that do not say what the thing is.
- **Efficiency:** repeated work in a loop, needless sequential calls that can be parallel, reading or fetching more than is used.
- **Project rules:** the rules of the `conventions` files and the rules of the stack the change touches (read them before editing).

Touch only the lines this change added or changed, and what they directly require. Behavior must stay the same; run the narrowest test that covers an edited file when one exists.

## Rules

- No report in the chat, no list of findings, no questions about what to fix. One line at the end: the summary path and the number of fixes.
- Do not look for bugs and do not review behavior: that is the next step. A defect noticed on the way goes into the summary under «Замечено», without a fix.
- Never commit, stage, stash or push.
- Never widen the scope: files the change did not touch stay as they are, unless a fix requires it.
- After the fixes, run the narrowest check that covers them (the scoped test or type-check); the full build and test pass belongs to the task's own final verification, not to this skill.

## Summary file

Written in Russian, at most 20 lines:

```markdown
# Simplify: <ветка или задача>

Правок: <число>
- <файл>: <что изменено и зачем, одна строка>

Замечено (не исправлялось)
- <файл:строка> <дефект или вопрос; раздел опускается, если пунктов нет>

Проверка: <команда и результат>
```

## Common Mistakes

| Mistake | Fix |
|---|---|
| Reviewing for bugs and fixing them here | Out of scope: note it under «Замечено», review is the next step |
| Writing the findings into the chat | Fix silently, keep one line in the chat, the rest in the summary file |
| Refactoring files the change did not touch | Scope is the diff only |
| Committing the fixes | Never; commits are the user's |
