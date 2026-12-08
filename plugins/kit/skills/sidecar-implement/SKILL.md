---
name: sidecar-implement
description: "Delegates implementation of an already-approved plan (from writing-plans) to a single long-running sidecar agent session (backend from dev-conventions: codex | claude | opencode; workspace-write-equivalent permissions, never git). The sidecar agent chooses and drives its own superpowers:subagent-driven-development or superpowers:executing-plans to work the plan end to end, including tests. Never touches git — the agent may not commit, and the skill never offers to. Always runs in the current working directory / current branch — there is no worktree mode and no mode choice. The agent runs in a sandbox-equivalent that cannot install dependencies, use Docker or reliably run tests, so it hands those steps back to the host agent via an IMPLEMENTATION_HANDOFF sentinel; the host executes them (install, confirm tests are red, confirm green), reports the results into the same session and resumes it — this keeps the plan's TDD order intact. Only when everything is green does the host finish and clean up all service artifacts; the code review is a separate step after implementation (the `check` stage of the task flow), not part of this skill. Invoke as `/sidecar-implement <plan-path>`."
---

# Sidecar Implement

Согласованный план реализует сайдкар-агент; вы (хост) запускаете его, выполняете то, чего не может его песочница, и один раз проверяете результат. Ревью кода — отдельный шаг после реализации. Git не трогают ни тул, ни агент, ни этот скилл: коммит здесь не делается и не предлагается ни при каком исходе.

## Вызов

```
/sidecar-implement <plan-path> [--profile=<имя> | --backend=<агент>] [--status | --reset]
```

Без `<plan-path>` остановитесь и спросите; «самый свежий план» не выбирайте. Агент пишет прямо в текущем каталоге и ветке, где запускать, не спрашивайте.

## Команды

`node "<Base directory for this skill>/../../tools/sidecar/cli/main.mts" implement <команда> <plan-path>`. Пишите путь всегда одинаково и в двойных кавычках.

| Команда | Что делает |
|---|---|
| `start [--max-checkpoints=N] [--timeout=<минуты>] [--profile=<имя>] [--save=project\|local]` | новый прогон |
| `resume [--result-file=<файл>] [--timeout=<минуты>]` | продолжить ту же сессию |
| `finish --reason=complete\|blocked\|checkpoint-cap\|aborted` | закрыть прогон |
| `status`, `reset` | состояние, начать заново |

`start` и `resume` печатают одну JSON-строку: `done`, `blocked`, `handoff`, `needs_resume`, `at_cap`, `message_path`, `state_dir`, `handoff_count`, `agent`. Состояние лежит в `.sidecar-implement/<slug>/`. Профили, выбор агента и разбор ошибок: `<base>/../../tools/sidecar/CONFIG.md`.

`start` принимает также `--model` и `--effort`. Чекпоинтов по умолчанию 14, не больше 20. `--result-file` (файл в `state_dir`, агент получит последние 40 000 символов) передаёт агенту результаты: он обязателен после handoff и отклоняется после обычного таймаута.

## Цикл

1. Нет `state.json` для этого плана — `start`, иначе `resume`. Профиль не спрашивайте: его разрешает тул.
2. Прогон долгий (до 45 минут на чекпоинт): запускайте фоном и ждите его завершения, не опрашивая по таймеру. Назовите пользователю профиль и агента.
3. По ответу:

| Ответ | Дальше |
|---|---|
| `done`, не `blocked` | проверка |
| `done` и `blocked` | `finish --reason=blocked`, сообщить причину; после её устранения повторный вызов продолжит прогон |
| `handoff` | выполнить запросы, затем `resume --result-file` |
| `needs_resume` | при `at_cap` — `finish --reason=checkpoint-cap` и показать `checkpoint-*-message.md`, иначе `resume` |
| ненулевой код | выполнить `hint` и остановиться, вслепую не повторять |

## Handoff: то, что не может песочница

Агент не может ставить зависимости, поднимать Docker и надёжно запускать тесты, а проект работает по TDD. Он копит такие шаги и возвращает их списком в разделе «## Handoff requests» файла `message_path`.

1. Выполните все запросы по порядку самыми узкими командами. Полный набор тестов и e2e — только если запрос именно об этом и правила репозитория разрешают.
2. Сверьте каждый результат с ожиданием:
   - установка: код 0, кратко какие пакеты;
   - «must FAIL»: красный засчитывается, только если тест падает из-за отсутствующего поведения. Синтаксис, битый импорт, конфиг или зависимость — `WRONG-REASON RED`; тест прошёл до реализации — `UNEXPECTED GREEN`;
   - «must PASS»: счётчики, при падении имена тестов и первые строки ошибок.
3. Запишите `<state_dir>/handoff-<handoff_count>-result.md`: на запрос блок с командой, кодом выхода, вердиктом (`AS EXPECTED | NOT AS EXPECTED | WRONG-REASON RED | UNEXPECTED GREEN`) и краткими доказательствами, без советов по исправлению.
4. `resume --result-file=<этот файл>`.

Не смягчайте вердикт и не правьте код или тесты агента, чтобы результат сошёлся. Если команду нельзя выполнить и у вас (нет Docker, нет сети), остановитесь и скажите, чего не хватает: handoff подхватится при следующем запуске. Один и тот же неуспешный запрос три раза подряд — зацикливание, остановитесь и сообщите.

## Проверка и очистка

Только при `done` без `blocked`. `finish` вызывается последним: он удаляет служебный каталог, и вернуть работу агенту после него нельзя.

1. Сами выполните сборку, линт и тесты: команды из раздела проверки плана, иначе из соглашений репозитория. Запрет репозитория на автоматический запуск полного набора тестов и e2e действует и здесь: запускайте названное в плане и затронутые тесты. Самоотчёту агента и прежним зелёным из handoff не доверяйте.
2. Красное — назад агенту: `<state_dir>/verification-<n>-result.md`, затем `resume --result-file`. Правило трёх повторов то же.
3. Зелёное — `finish --reason=complete`: сводка придёт в поле `summary`, каталог состояния удалится.
4. Если репозиторий требует удалять план после реализации, удалите его сами: агенту это запрещено.
5. Если агент всё же сделал коммит, скажите об этом заметно.

## Отчёт

```
sidecar-implement <plan-path>: готово за N чекпоинтов (профиль, агент/модель).
Проверка: сборка / линт / тесты — по строке.
TDD через handoff: сколько раз, где подтверждены красный и зелёный.
Изменения: сколько файлов, не закоммичены.
```

План не дробите на группы задач: это делает сам агент.
