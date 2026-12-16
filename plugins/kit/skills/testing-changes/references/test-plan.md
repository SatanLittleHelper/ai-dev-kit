# Test Plan

## 1. Collect the inputs

Run `inspect` (with `--base <ref>` when you know the branch was created from another branch). It returns the changed files (`scope`), the ticket and task documents, e2e suites, the surface of each file, the run id and the paths for the plan, the report and the evidence.

Read the changed files and their diff against `scope.base`, not just the list.

## 2. Read the task documents

Read `documents`. No documents is fine: say so in the plan. Take expected results from the design's requirements and success criteria and the plan's checks. Where a document and the code disagree, record it under "Open questions" in the plan instead of choosing silently.

## 3. Turn changes into tests

For every changed unit write: observable behavior before → after, inputs that matter, failure branches. Then choose tests:

- the happy path of each changed behavior;
- each validation, error or edge branch the diff adds or touches;
- one regression check per neighboring behavior that shares the changed code;
- nothing for a pure refactor with no observable change (list it under "Not covered").

Unit tests, lint and build are not part of this plan: the project's pre-push hook and the PR-stage CI verify them. Automated e2e specs are not part of it either — they are neither picked nor run here.

### Existing e2e specs

Do not include them in the plan: the e2e set is verified by pre-push and CI when the branch is pushed and the PR is created (`rules/base/test-execution-policy.md`). The `e2e` suites in the `inspect` answer are ignored.

## 4. Classify every test

`surfaces` of the `inspect` answer groups the changed files by kind. For `unclassified` files infer from the code (HTTP controllers → `api`, Angular/React app → `web`, Max bot or mini app → `max-bot` / `max-miniapp`); unsure: ask. Files with no observable behavior need no kind.

| Kind | Tool | Rule |
|---|---|---|
| `api` | `curl` | status, body, headers |
| `web` | Playwright | the backend is covered through the page's own network requests |
| `max-bot`, `max-miniapp` | Playwright on the web version of Max | never a desktop or mobile client |

## 5. Write the plan

Write the plan in Russian with the template below. Every test has preconditions and data, numbered steps, an expected result, side effects and cleanup. Secrets appear as variable names, never values. The plan is not sent for approval: save it (§ 6) and go on to Phase 3.

```markdown
# Тест-план: <тикет> <название>

**Ветка:** `<ветка>` (база: `<база>`)
**Документы задачи:** <пути или «нет»>

## Что меняется
<2-5 строк: поведения, а не файлы>

## Приложения к запуску
<все приложения из конфига; отметить, какие нужны тестам>

## Предупреждения
<профиль Playwright, вход в Max, побочные эффекты, внешние сервисы>

## Открытые вопросы
<расхождения документов и кода или «нет»>

## Тесты

### T1. <название> (<api | web | max-bot | max-miniapp>)
- **Предусловия и данные:** <пользователь, тикет, переменные окружения>
- **Шаги:**
  1. <конкретная команда curl или действие в браузере>
  2. ...
- **Ожидаемый результат:** <статус, тело, текст в интерфейсе, отсутствие ошибок в консоли>
- **Побочные эффекты и уборка:** <записи в БД, сообщения в Max, как откатить>

## Не проверяется
<что и почему>
```

## 6. Save the plan

Save it to `planPath` of the `inspect` answer. Never commit the plan unless the user asks.
