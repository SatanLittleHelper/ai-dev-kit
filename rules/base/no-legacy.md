# No Legacy

Applies to any change that replaces, renames, removes or reshapes existing behavior, a format, an API, a CLI command, a config or a data schema. Design stays with brainstorming; this file decides what happens to the old thing.

## Default

The old thing is replaced, not kept beside the new one. Do not leave aliases, re-exports, reading of both the old and the new format, fallbacks to the old format, migration shims, transition periods, or flags that switch back to the old path. Code made dead by the change is deleted together with its tests.

## When to ask the user

Ask only when at least one holds:

- an uncontrolled consumer is known: another repository or a project on the submodule, an external caller of a published API or CLI, a user's config, data already written — whatever the formal visibility of the interface;
- the old thing is a public contract (published API, CLI command, config format, stored data) and uncontrolled consumers cannot be excluded.

Do not ask when every caller lies in this repository and is updated in the same change (an internal rename). When unsure whether a consumer is controlled, ask.

## How to ask

Name the uncontrolled consumers one by one, or ask whether anything outside the code of the task reads the old thing. Until the user decides, leave the disputed path as it is: do not delete it, do not keep it silently, do not close the stage. «Не знаю» is not a decision: return to the question.

- «Не нужна» — delete the old thing.
- «Нужна» — keep exactly the paths named in the record, nothing beyond them. Confirmed unknown readers are recorded as the reason «неизвестные читатели».
- Stored data — a migration is a one-off transfer, after which the old reading is removed. Refusing the transfer needs the user's explicit acceptance that the existing data becomes unreadable.

## The record

One source per task: `tmp/flow/<task id>/compat.md` (`tmp/compat.md` when working without `flow`). Create it at the first entry; a missing file means «no entries» and is not a finding. Record every decision a question was asked about, including «не нужна». Entries are written in Russian:

```markdown
## <N> · <путь>
Причина: <кого это обслуживает>
Решение: совместимость | перенос данных | отказ от переноса, потеря данных принята | не нужна
Удалить, когда: <условие или «не определено»>
```

Write the entry to the file immediately after the user's answer, before anything else. A new decision on the same path gets the next number and replaces the earlier one; on any conflict the higher number wins. Documents (spec, plan) carry a «Совместимость» section as a copy of the decisions at the time of writing: copy them from the file when you write the document; the file is authoritative. A decision made after a document was approved goes into the file; the approved document is brought in line only by the usual actualization rule (`rules/skills/document-approval.md`, in a task `flow sync`). The record lives for the current task: the next task that touches kept compatibility treats it as ordinary existing code and asks again. Never leave a comment about compatibility in the code.

## Examples

| Situation | What to do |
|---|---|
| Rename an internal function, all callers are in this repository | Replace the calls, delete the old name, do not ask |
| Change the format of a config that user projects already contain | Ask; until the answer keep the disputed reading untouched |
| The user says «нужна» for the old CLI flag `--x` | Keep `--x` only, write entry `1 · --x`, add nothing else |
| Records already written in the old format | Ask; on «нужна» write a one-off transfer, then delete the old reading; on a refusal record the accepted data loss |

## Stage duties

- `spec` and `plan` do not design compatibility, migration or a transition period without the user's decision.
- `implement` does not build them either; the decision is written to the record and its number goes into the stage summary.
- `simplify` never deletes compatibility: a second path the task added without a record, and a kept path the record does not name, go under «Замечено».
- `check` and the document review treat compatibility without a record, a kept path the record does not name, and a refused data transfer without the accepted loss as significant findings; an implementation within the record is not a finding. When removing a disputed path needs the user's decision, ask first, write the answer, then fix.

The native `/simplify` of Claude Code does not read this kit: there the protection is this rule, the stage packages and the `check` stage.
