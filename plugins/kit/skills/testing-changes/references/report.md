# Report

Written after the tests while the apps are still running, in Russian, from the recorded results. Every claim has evidence from the run; never write "passed" for a test that was not run.

**Evidence goes into the report itself, as data.** The report is read in Plannotator, where file links cannot be opened. For every test (passed or failed) paste the actual data in a code block: the DB query output, the `curl` status and response body, the script output, a snapshot or console excerpt. Trim long output to the lines that prove the result and say it was trimmed. A path under `tmp/reports/<run>/` may be added next to the data, never instead of it. Screenshots are the only evidence that stays a path: describe in words what the screenshot shows.

## Summary

Write the results to `<evidenceDir>results.json` as `[{ "id": "T1", "status": "passed | notes | failed | skipped", "reason": "<for skipped>" }]` and run `summary --plan <plan> --results <that file>`. Insert its `markdown` (verdict, summary, results, skipped tests) into the report as is; follow `detailsOrder` in «Подробности». `failed`: fix the results file or run the missing test — never edit the counts by hand.

## Template

```markdown
# Отчёт о тестировании: <тикет> <название>

> Чтобы завершить тестирование и остановить запущенные приложения, нажмите «Done» в Plannotator. Пока отчёт не одобрен, приложения продолжают работать.

**Дата:** YYYY-MM-DD
**Ветка:** `<ветка>`
**Тест-план:** `<путь>`

<markdown из `summary`>

## Подробности

Порядок: сначала тесты «пройден с замечаниями», затем остальные пройденные. Провалы описаны в разделе «Ошибки».

### T1. <название> (с замечаниями)
- **Ожидалось:** <из тест-плана>
- **Получено:** <факт одной-двумя строками>
- **Замечания:** <что отклоняется от идеала, хотя ожидаемое выполнено>
- **Данные:**

```
<вывод БД, статус и тело ответа curl, вывод скрипта: сами данные, не ссылка на файл>
```

(блок на каждый пройденный тест; у тестов с замечаниями поле «Замечания» обязательно)

## Ошибки

### T2. <название>
- **Ожидалось:** <из тест-плана>
- **Получено:** <факт: статус, тело, текст в интерфейсе>
- **Отличие:** <что именно не совпало>
- **Шаги воспроизведения:** <команды и действия>
- **Доказательства:** <ответ curl, фрагмент лога и вывод скрипта прямо в блоке кода; для скриншота путь и описание словами>
- **Предположительная причина:** <если ясна по логам, иначе «не установлена»>

## Побочные эффекты после тестов

<что осталось и что сделать вручную, или «нет»>

## Окружение

<какие приложения запущены и работают до одобрения отчёта, какие были чужими, где логи>
```

Status `пройден с замечаниями`: the expected result is met, but something worth the reader's attention was seen (warning in logs, slow response, UI glitch, deviation from the plan that is not a failure). Such tests count as passed in the verdict, and their details come first in «Подробности», before plain passed tests.

## Save

Save the report to `reportPath` of the `inspect` answer (`cleanup` expects it there).

## Show

Show the saved report with Plannotator: invoke the `plannotator-annotate` skill on the report file. Keep the turn open until it returns a final result; an empty poll is not a result. Outcomes: approved ("Done") → Teardown, then `cleanup` (`references/environment.md` § Teardown). Annotations → handle each one; the apps keep running, so a re-check is possible; show the updated report again. Dismissed → Teardown only (plan and report stay). Then process every annotation before continuing. Fix code only if the user asks. Never commit the report unless the user asks.
