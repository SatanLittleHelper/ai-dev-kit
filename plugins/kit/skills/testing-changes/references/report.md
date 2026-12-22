# Report

Written after the tests while the apps are still running, from the recorded results. Every claim has evidence from the run; never write "passed" for a test that was not run. Run `summary` first: it decides whether a report is needed at all.

## Summary

Write the results to `<evidenceDir>results.json` as `[{ "id": "T1", "status": "passed | notes | failed | skipped", "reason": "<for skipped>" }]` and run `summary --plan <plan> --results <that file>`. `failed`: fix the results file or run the missing test — never edit the counts by hand.

`showReport: false` (every planned test passed, no notes, no skips): no report file and no Plannotator, do not ask the user for anything. Run Teardown, then `cleanup` (`references/environment.md` § Teardown), say in a few lines the verdict, the number of tests and any side effect that could not be undone, and go on (in a task flow: record the same as the `local-test` evidence and close the stage). The sections below do not apply.

## Report with findings

`showReport: true`: write the report. Insert the `markdown` of `summary` (verdict, summary, results, skipped tests) as is. «Подробности» holds only the tests of `detailsOrder`, in that order: failed first, then passed with notes. Passed tests get no detail block, only their row in the results table. `detailsOrder` empty (only skips): drop «Подробности».

**Evidence goes into the report itself, as data.** The report is read in Plannotator, where file links cannot be opened. For every test in «Подробности» paste the actual data in a code block: the DB query output, the `curl` status and response body, the script output, a snapshot or console excerpt. Trim long output to the lines that prove the result and say it was trimmed. A path under `tmp/reports/<run>/` may be added next to the data, never instead of it. Screenshots are the only evidence that stays a path: describe in words what the screenshot shows.

## Template

```markdown
# Отчёт о тестировании: <тикет> <название>

> Чтобы завершить тестирование и остановить запущенные приложения, нажмите «Done» в Plannotator. Пока отчёт не одобрен, приложения продолжают работать.

**Дата:** YYYY-MM-DD
**Ветка:** `<ветка>`
**Тест-план:** `<путь>`

<markdown из `summary`>

## Подробности

### T2. <название> (провален)
- **Ожидалось:** <из тест-плана>
- **Получено:** <факт: статус, тело, текст в интерфейсе>
- **Отличие:** <что именно не совпало>
- **Шаги воспроизведения:** <команды и действия>
- **Доказательства:** <ответ curl, фрагмент лога и вывод скрипта прямо в блоке кода; для скриншота путь и описание словами>
- **Предположительная причина:** <если ясна по логам, иначе «не установлена»>

### T1. <название> (с замечаниями)
- **Ожидалось:** <из тест-плана>
- **Получено:** <факт одной-двумя строками>
- **Замечания:** <что отклоняется от идеала, хотя ожидаемое выполнено>
- **Данные:**

```
<вывод БД, статус и тело ответа curl, вывод скрипта: сами данные, не ссылка на файл>
```

## Побочные эффекты после тестов

<что осталось и что сделать вручную, или «нет»>

## Окружение

<какие приложения запущены и работают до одобрения отчёта, какие были чужими, где логи>
```

Status `пройден с замечаниями`: the expected result is met, but something worth the reader's attention was seen (warning in logs, slow response, UI glitch, deviation from the plan that is not a failure). Such tests count as passed in the verdict, but the report is shown for them; their details follow the failed ones.

## Save

Save the report to `reportPath` of the `inspect` answer (`cleanup` expects it there).

## Show

Show the saved report with Plannotator: invoke the `plannotator-annotate` skill on the report file. Keep the turn open until it returns a final result; an empty poll is not a result. Outcomes: approved ("Done") → Teardown, then `cleanup` (`references/environment.md` § Teardown). Annotations → handle each one; the apps keep running, so a re-check is possible; show the updated report again. Dismissed → Teardown only (plan and report stay). Then process every annotation before continuing. Fix code only if the user asks. Never commit the report unless the user asks.
