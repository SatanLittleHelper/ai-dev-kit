# C4. `kit update`: предпросмотр обновления

## Цель

`kit update` умеет показать, что произойдёт, до применения: текущая и целевая версии кита, какие компоненты добавятся/обновятся/исчезнут и какие существенные изменения workflow затронут проект. Просмотр не меняет проект; недоступность источника версий отображена явно.

```bash
node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts update --preview [--text]
```

## Подход

Флаг `--preview` у существующего `update`: резолвит целевую версию read-only-git-операциями и останавливает прогон до любого применения.

1. **Резолв версий.** Текущая — `git -C .claude/ai-dev-kit rev-parse HEAD` (как `head()` в `update.mts`). Целевая — `git -C .claude/ai-dev-kit ls-remote --symref origin HEAD` (зеркалит то, куда пойдёт `submodule update --remote`, — remote HEAD дефолтной ветки; без константы ветки). Ошибки (нет сети, недоступен remote, таймаут) → `blocked` «источник версий недоступен, применение не начиналось» с причиной — код 2.
2. **Что изменится.** Разница реестров old/new: old читается `git show <currentSha>:registry/components.json`, new — содержимое целевой версии без checkout (`git -C .claude/ai-dev-kit fetch origin <target>` + `git show <target>:registry/components.json`; объект кладётся в commondir, рабочее дерево и указатель не трогаются). Запись считается изменённой при структурном различии `source` (включая `source.sha` внешних пинов) или `delivery`. Существенные изменения workflow — заголовки коммитов old..new по сигнатурам области (`rules/`, `plugins/kit/skills/`, `tools/flow`, `pr-flow`, `setup.sh`, установщики). Если old не предок new (force-push) — `merge-base`-диапазон либо честная пометка «история переписана, показаны последние K»; если `git log` упал — блок workflow = «история недоступна», превью продолжает отдавать версии/компоненты (не убивает весь отчёт).
3. **Read-only через allow-list, не через `readOnly`-профиль.** Существующий флаг `readOnly` (sandbox-exec/bwrap) **запрещает сеть** (`deny network*`/`--unshare-net`) и годится только локальным `show`/`status`/`rev-parse`. Сетевые read-операции (`ls-remote`, `fetch`) идут вне него. Гарантию R3 (дерево не тронуто) обеспечивает allow-list argv, разрешённых превью: `{rev-parse, ls-remote, fetch, show, status, log, merge-base}` (git-диапазон истории — по решению тест-плана R2) — любой иной вызов в тестах = красный; на живой машине — отсутствие записей в рабочее дерево (`git status --porcelain` submodule пуст до/после).
4. **Отделён от применения.** `--preview` возвращает отчёт ДО `submodule update --init --remote` и до `stepPlans`; обычный `kit update` не меняется. Планируемые шаги применения (`stepPlans`) в превью НЕ пересказываются — человеку одна следующая команда: `nextCommand` = `kit update [--agents <разрешённый список>]` (согласовано с `--text`-строкой «Применение: …»).
5. **Агенты.** Превью read-only и версиями от агентов не зависит ⇒ НЕ спрашивает: список берётся как `kit status` — `kit.agents` → детект по файлам (`detectAgents`), источник в `agentsFrom`; `nextCommand` отображает конкретный `--agents …`. `needs-input` у превью нет.

Отклонены: отдельная `kit update plan`-подкоманда (флаг честнее — один объект); пускать сетевые вызовы под существующий `readOnly` (запрещает сеть — превью валилось бы всегда); dry-run всего apply-пайплайна (семантика `--dry-run` занята install).

## Требования

### R1 Команда и коды

| Код | Когда |
|---|---|
| 0 | превью построено (в т.ч. «обновлений нет» — пустые диффы; workflow-блок может быть «история недоступна») |
| 2 | источник версий недоступен (ls-remote/fetch), вне git/субмодуля, битый old/new реестр — с явной причиной и словом «применение не начиналось» |

`1` по определению не эмитится (применение не начинается). Флаги: `--preview` (+ `--text`). `--from-sha` с `--preview` — недопустимо (код 2: вне контракта re-exec). `needs-input` нет (см. Подход 5).

### R2 Отчёт превью

JSON: `{ result:'preview', currentSha, targetSha, upToDate: bool, agents:[…], agentsFrom:'config'|'files', components:{added:[id…],updated:[{id,bits:('source'|'delivery'…)}],removed:[id…]}, workflow:{significant:[commit-subject…], rewritten?:bool, note?:string}, nextCommand:'kit update --agents …' }`. `workflow.significant` — полный массив (обрезка только в `--text`, кап — параметр плана); `rewritten`/`note` при не-предковом old. `--text`: версии, три дифф-группы («обновлений нет» если пусто), workflow (обрезанный капом), «Применение: <nextCommand>».

### R3 Read-only гарантия

Превью исполняет только allow-list argv (Подход 3); рабочее дерево submodule и проект не изменяются (проверка снапшотом дерева + `git status --porcelain` submodule до/после в тестах на подменном `Runner`). Сеть используется только для `ls-remote`/`fetch` object-read; это осознанное отличие от `readOnly`-профиля doctor.

### R4 Совместимость и какая копия CLI

- Обычный `kit update` (без `--preview`), `--from-sha`-re-exec, `UpdateReport`, существующие флаги — не затронуты. Превью — новый top-level результат в той же оболочке `update` (общие коды/`Runner`/разблокировки), а НЕ поля `UpdateReport`; на этом «надстраивание над UpdateReport» (оговорка спеки C2) считается выполненным — наследуется контейнер и конвенция, не схема.
- `--preview` обслуживает **копия из submodule** (путь как в Цели): в Claude Code агентский вход через кэш плагина (`update-ai-dev-kit/SKILL.md`) вызывает старую копию, которая отвергнет `--preview` («флаг недопустим») до обновления кэша marketplace — отказ старой копии = подсказка «обновите кит / перезапустите агента»; в OpenCode skills указывают на submodule и флаг работает сразу.

## Ограничения

- `fetch`/`ls-remote` — сетевые; вне сети превью честно `blocked/2` (это и есть «источник недоступен»). Read-only-изоляция (sandbox/bwrap) на сетевые вызовы НЕ накладывается (см. Подход 3); `show`/`status` — можно под изоляцией.
- Русский текст; machine-ключи латиница. Тесты unit на подменном `Runner` (реального git/сети в CI нет; allow-list —argv матчинг).

## Допущения (без подтверждения владельцем)

- `[ПРЕДПОЛОЖЕНИЕ]` target = remote HEAD (`ls-remote --symref origin HEAD`), что зеркалит `submodule update --remote`; отдельная настройка ветки — не C4.

## Вне шага

- Отчёт о результате обновления (C5), откат к предыдущему состоянию (C6). Для внешних компонентов, запиненных `source {url, sha}` в реестре, превью показывает запись как есть; политика перепина/обновляемости — не C4 и не C6. `autoUpdate`-политика сохранена без изменений (правило — из спеки B2 `consumer-adapters`, не C4).
