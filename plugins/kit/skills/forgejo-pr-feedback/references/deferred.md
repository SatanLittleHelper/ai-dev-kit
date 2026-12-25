# Deferred items

Comments of class `todo`: right, but can wait.

## The choice

First show the assessment of these items in the chat (place, comment, what the change is), then ask in Russian what to do with them:

| Deferred items | Options |
|---|---|
| one | исправить сейчас (`now`) / отдельным PR (`pr`) |
| several | исправить сейчас (`now`) / одним отдельным PR на все (`pr`) / оставить TODO в коде (`code`) |

The user may split the items between the options. There is at most one follow-up PR for all `pr` items.

## TODO in the code (`how: code`)

A comment at the place of the remark, in the comment syntax of that file:

```ts
// TODO(pr-42): вынести проверку email в pipe — сейчас она дублируется в create() и update()
```

`pr-42` is the PR number. The text says what to do and why, and must be understandable without opening the PR. A `todo` item is always an inline comment, so the place of the remark is known; the code around it is in the plan card. The reply: «Оставил TODO в `path:line`».

Later, on a request like «исправь TODO из PR 42»: find them with `rg -n 'TODO\(pr-42\)'` (all reviews: `TODO\(pr-`), fix each and delete its comment.

## Separate PR (`how: pr`)

1. Finish the changes of the current PR first. Ask the user to allow the commit and push and follow the project's rules. Without them there is no follow-up branch: say what you are waiting for.
2. `git checkout -b <headRef>-followup` from the pushed `headRef` (or the project's branch naming), make the `pr` changes there and run the project's checks.
3. Show the code of the fix **before the PR exists**: step 5a of `SKILL.md` on this branch (simplify, then the uncommitted diff in Plannotator). So nothing is committed or pushed here until the diff is `approved`; not `approved` → no follow-up PR, leave the changes in the working tree and say so.
4. Open the PR by the steps of `<base>/../pr-flow/SKILL.md` (read the file; this applies in every agent, even where that skill is marked as Codex only; `<каталог-навыка>` there is `<base>/../pr-flow`). One difference: the base of the PR is `headRef` of the current PR, not the default branch. The choice «отдельным PR» is the request to create the PR.
5. `git checkout <headRef>`.
6. The reply: «Вынесено в отдельный PR: <link>», posted by step 6 of `SKILL.md`.
7. In step 7 offer to merge the **current** PR, as `pr next` advises; never the follow-up one. After that merge Forgejo retargets the follow-up PR to the base branch itself.
