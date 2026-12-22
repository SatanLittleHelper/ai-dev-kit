# A3 — Сокращение дублей в always-on правилах

## Цель

Уменьшить постоянный контекст каждой сессии: каждое требование записано в always-on наборе один раз, а то, что отклоняет линтер кита, не повторяется текстом.

## Контекст

- Always-on набор — семь файлов из блока `kit:imports` в `rules/RULES.md`, около 27,7 тыс. символов; из них `core.md` и `orchestrator.md` — около 17 тыс.
- Матрица A1 не нашла ни одного правила с полным покрытием линтером. Основной объём повторов — между самими текстами.
- Решение пользователя: кроме повторов текста убрать и то, что линтер проверяет частично. Принятое следствие: убранные требования перестают действовать там, где проверка не работает, — в проектах без подключённого набора, где линтер не запускают или правило переопределено, и в файлах, исключённых из линтера (`*.spec.ts`, `*.test.ts`, `*.stories.ts`, `*.e2e-spec.ts`).

## Требования

1. **Одно место для каждого требования.** Гейты и запреты остаются в `rules/core.md`, соответствие «ситуация → что прочитать или вызвать» — в `rules/orchestrator.md`, правила кода — в своих файлах `rules/base/`. Повторы из таблицы «Повторы текста» убраны.
2. **Ни одно требование не пропадает при объединении.** Если в убираемой копии есть деталь, которой нет в остающейся, деталь переносится.
3. **Убран только текст, нарушение которого линтер отклоняет.** Что именно убирается и что остаётся, задаёт таблица «Текст под линтером». Непроверяемые части правил сохраняются.
4. **Заголовки разделов сохраняются.** На них ссылаются README, `CLAUDE.md` и другие правила; в частности «Skill IDs across agents», «Subagent models», «Routing», «Chaining», «Project config».
5. **Маршруты не теряются.** Подробные правила не меняются, кроме перечисленного в разделе «Автокоммит». Каждая пара «условие → файл, навык или команда» из always-on набора остаётся после сокращения: при переносе строки таблицы в `core.md` переносятся и её условия (например, «bug fix» у тестов, «точная команда установки» у недоступной зависимости).
6. **Доставка трём агентам не меняется** и проверена для каждого по таблице «Проверка доставки».
7. **Описания соответствуют правилам:** README не называет в always-on файлах того, что из них убрано.

## Что считается повтором

Повтор — второе изложение того, что надо или нельзя делать. Указатель — ситуация и путь к файлу или имя навыка без пересказа требований — повтором не считается и допускается.

## Повторы текста

| Требование | Где повторяется сейчас | Остаётся |
|---|---|---|
| Изменение кода и задачи — через `task-flow`, лёгкий маршрут `quick` | `core.md`, строка таблицы и первый пункт «Chaining» в `orchestrator.md` | `core.md`; описание того, что делает сам `flow`, убирается |
| Согласование документа вне задачи | `core.md` (два абзаца), три строки таблицы и «Chaining» | строки таблицы — указатели «какой файл читать»; «Chaining» — порядок документов; в `core.md` — указатель на `rules/skills/document-approval.md` |
| Тесты перед реализацией и исправлением ошибок, объём TDD | `core.md`, строка «Test-worthy implementation or bug fix», «Chaining» | `core.md`; отдельная строка «Test scope, assertions, or coverage» остаётся в таблице |
| Чтение правил перед коммитом | `core.md`, строка таблицы | `core.md`; запрет автокоммита отменяется, см. «Автокоммит» |
| Проверки перед «готово» | `core.md`, строка таблицы | `core.md` |
| Недоступный навык, файл или CLI | `core.md`, строка таблицы, абзац под таблицей | `core.md` |
| Замена поведения и `no-legacy.md` | `core.md`, строка таблицы | `core.md`, с перечнем видов изменений из строки таблицы |
| Поиск по коду делегируется | `core.md`, строка таблицы | запрет с причиной — в `core.md`; в строке таблицы — условие, выбор агента и формат ответа |
| Чтение правил стека | две строки таблицы и пункт «Chaining» | строки таблицы |
| Общие фразы «применяй правила и маршруты» | `core.md`, два абзаца | одно предложение |
| Документы на русском | `core.md`, `workflow-and-misc.md` | `workflow-and-misc.md` |
| Константы и второй потребитель, классы ошибок | `file-structure.md`, `workflow-and-misc.md` | `file-structure.md`; в `workflow-and-misc.md` — только про имена и сырой SQL |

### Коммит и «готово»: что именно меняется

Оба требования сейчас записаны дважды, почти одними словами. Действие не меняется: остаётся одна копия.

**Коммит и ветка**

- `core.md` (остаётся): «Before committing or branching: read `rules/base/git-and-commits.md`.»
- `orchestrator.md` (убирается): строка таблицы «Commit or branch → Read `rules/base/git-and-commits.md`».

Агент по-прежнему читает правила перед коммитом или созданием ветки. Запрет автокоммита отменяется — см. следующий раздел. Полные тексты обоих правил — в приложении.

**Проверки перед «готово»**

- `core.md` (остаётся): «Before claiming work complete, fixed, or passing: run the relevant checks and read/apply `rules/skills/verification-before-completion.md`.»
- `orchestrator.md` (убирается): строка таблицы «Claim work complete, fixed, or passing → Read … and run its required checks».

Единственная деталь строки, которой нет в `core.md`, — проверки берутся из самого файла правила; в `core.md` добавляется «and run its required checks».

## Автокоммит

Решение пользователя: автоматический коммит не запрещать. Это изменение поведения сверх сокращения дублей.

**Предлагаемые границы:**

- Агент может сам сделать коммит, когда работа закончена и проверки пройдены; отдельная просьба не нужна.
- Остаётся без изменений: не коммитить в trunk, проверять имя ветки, один итоговый коммит на задачу, формат сообщения, субагенты не коммитят, отдельные спеки не коммитятся.
- `push`, создание и merge PR по-прежнему требуют подтверждения или согласованной стадии `review`.

**Что меняется:**

| Файл | Изменение |
|---|---|
| `rules/core.md` | убирается «Never commit automatically» |
| `rules/base/git-and-commits.md` | вместо «только после явной просьбы» — разрешение в указанных границах; из «Common Mistakes» убирается автоматический коммит, «один коммит на задачу плана» остаётся ошибкой |
| `plugins/kit/skills/roadmap/SKILL.md` | раздел «Commit policy»: документы роадмапа входят в коммит по тем же правилам |
| `rules/skills/executing-plans.md`, `rules/skills/plannotator.md` | снимается только запрет коммита; push и PR — по просьбе или согласованной стадии `review` |
| `plugins/kit/skills/roadmap/references/executing-checkpoints.md` | то же |
| `plugins/kit/skills/task-flow/SKILL.md`, `plugins/kit/tools/flow/src/stage-work.mts` | при несогласованной `review` явная просьба нужна только для push |

Запреты внутри отдельных навыков (`simplify`, `forgejo-pr-feedback`, `testing-changes`) не меняются: они описывают, что делает сам навык.

## Текст под линтером

| Правило | Убирается | Остаётся на тексте |
|---|---|---|
| Суффикс `Interface` (`naming.md`) | пункт целиком | — |
| `interface` или `type` (`naming.md`) | предложение о выборе | повторное использование композиции |
| Утверждение `!` (`naming.md`) | общий запрет | `field!: T` допустим только в DTO — это линтер не ловит |
| Чистые данные в `*.constants.ts` (`file-structure.md`, `workflow-and-misc.md`) | повторное объяснение запрета | куда переносить вычисляемые значения (`*.helpers.ts`) |

В части «`interface` или `type`» после удаления действует поведение линтера, которое уже есть: объектный тип описывается через `interface`, в том числе там, где формулировка «literal types» читалась как разрешение на `type`.

Не сокращаются:

- **Объект параметров (`class-structure.md`)** — деструктурирование, размещение типа и исключения линтер не проверяет; без основной фразы они теряют смысл.
- **Подавления типов и линтера** — линтер видит директиву `@ts-expect-error` или `@ts-ignore`, но не заставляет остановиться и спросить пользователя.
- **`let` с последующим присваиванием** — `prefer-const` не ловит присваивание внутри `try/catch`.

### Почему линтер не ловит `field!: T`

Это две разные конструкции. `value!` в выражении — утверждение не-null, его отклоняет `@typescript-eslint/no-non-null-assertion`. `field!: T` в объявлении поля — утверждение о присваивании (definite assignment): в синтаксическом дереве это свойство класса с признаком `definite`, и названное правило его не проверяет. Это закреплено тестом кита: `value!` даёт ошибку, `field!: string` — нет.

Поймать это можно отдельной проверкой, но ей нужно отличать DTO от прочих классов (по имени файла или класса). Изменение правил линтера не входит в этот шаг, поэтому фраза остаётся в тексте.

Выигрыш от этой таблицы небольшой, в пределах тысячи символов; основной даёт таблица повторов.

## Проверка доставки

| Агент | Путь текста к потребителю | Что проверяется |
|---|---|---|
| Claude Code | `@import` `rules/RULES.md` из `CLAUDE.md`, файлы читаются из подмодуля | `kit:imports` не изменён, каждый из семи файлов на месте, `kit registry validate` проходит |
| Codex | блок `AGENTS.md`, собранный адаптером Codex | во временном проекте блок содержит дословно все семь новых файлов и `rules/codex.md` |
| OpenCode | блок `AGENTS.md`, собранный адаптером OpenCode | то же самое, отдельным прогоном этого адаптера |

## Подход

Правки в тексте семи always-on файлов и, при необходимости, в README; для автокоммита — ещё в `git-and-commits.md` и `roadmap/SKILL.md`. Структура набора, `kit:imports`, реестр, линтер и хуки не меняются.

Отклонённые варианты:

- **Объединить `core.md` и `orchestrator.md` в один файл** — меняет набор, реестр и ссылки, а выигрыш тот же.
- **Вынести справочные блоки в файл по требованию** — это не устранение дублей; агент может его не прочитать.

## Совместимость

Решение пользователя: **не нужна**. Проекты-потребители получают новые тексты после обновления кита, переходного периода и копий старых формулировок нет.

## Границы

Не входят: обязательность запуска линтера и проверок перед PR (B1, B2), уточнение двусмысленных формулировок, не связанное с сокращением, изменения правил линтера, матрица A1 (не переписывается).

## Критерии успеха

| Требование | Как проверяется |
|---|---|
| 1–3 | По диффу для каждой убранной фразы названо место, где требование осталось, или правило линтера из таблицы; результат — список в файле доказательства стадии `check` |
| 3 | Перед правкой blob-хеши источников матрицы A1 сверены с текущими, изменённые перечитаны; для каждой убранной фразы записаны правило линтера, его область и тест на это нарушение (нет теста — тест добавляется или фраза остаётся); `node --test 'tests/lint-*.test.mjs'` проходит |
| Автокоммит | Поиск по `rules/` и `plugins/kit/skills/` не находит общего запрета автокоммита; ограничения из раздела «Автокоммит» в тексте сохранены |
| 4 | Заголовки разделов до и после совпадают |
| 5 | Списки пар «условие → файл, навык или команда» до и после сверены |
| 6 | Проверки из таблицы «Проверка доставки» |
| 7 | README сверен с изменёнными файлами |
| Цель | Суммарное число символов семи файлов `kit:imports` строго меньше исходного; значения до и после записаны в доказательстве |
| весь шаг | Тесты затронутого (список в плане) проходят; полный набор проверяет CI при создании PR |

## Приложение: текущие тексты правил

### `rules/base/git-and-commits.md`

```markdown
# Git: Branching & Commits

## Branching

Never commit directly to `main` (or the repository's trunk). Before **every** `git commit`, run `git branch --show-current`. If it is the trunk, stop, propose a task-derived branch name, get the user's confirmation, then create and switch to it. If a commit already landed on the trunk, branch from it and reset the trunk to its remote tracking ref only when it was not pushed.

If the task number is already known, the branch name is exactly that number (`<PREFIX>-NNN`, with `ticketPrefix` from `.claude/dev-conventions.json` via `rules/orchestrator.md`) and nothing else: no type prefix, slug, description, or username. Use a descriptive task-derived name only when no task number exists yet. Never invent the number.

Release branches use `r<YY>.<Q>.<NN>` (for example `r26.1.01`), release tags append `t`, and hotfix branches use `<release-number>-hf<NNN>`.

## Commits

- Run `git commit` only after an explicit user request; never automatically after a task or plan.
- Before committing, check that the current branch name matches the task number when it is known (e.g. from the user, the plan, or the commit's ticket prefix): it must be only `<PREFIX>-NNN`. If the branch has extra parts (slug, type prefix) or a different number, stop, tell the user, and propose renaming (`git branch -m`) — do not commit until they confirm. Release and hotfix branches are exempt.
- Do not ask the user to confirm the commit message: write it by these rules, run `git commit` right away and show the exact message in the reply after the commit. A request to create a PR is also a request to commit.
- Use one final commit per feature; implementer subagents never commit.
- Do not commit single spec/design documents (`docs/superpowers/specs/` and similar). Roadmap documents under `docs/<feature-slug>/` (roadmap, designs, step plans, state files) are permanent git history: when a commit is requested, include them or ask which files to include; never exclude them silently.
- Message: past tense, one line, no body, bullets, `Co-Authored-By`, `Claude-Session`, or other attribution trailer.
- Use the same language as the user (default: Russian). A project may override this.
- If the project uses ticket prefixes, read `ticketPrefix` from `.claude/dev-conventions.json` via `rules/orchestrator.md`; never invent one. Format: `[<PREFIX>-NNN] type(scope): Прошедшее время, заглавная буква`. Projects without a tracker omit the prefix.

## Common Mistakes

| Mistake | Fix |
|---|---|
| Automatic commit or one commit per plan task | Wait for the user; make one final commit |
| Branch name with a slug or type prefix when the task number is known (`feat/PROJ-123-login`) | Name it exactly `PROJ-123`; at commit time, flag and propose renaming |
| Commit on trunk | Run the branch check and create a confirmed branch |
| Asking the user to confirm the commit message | Commit right away and show the message in the reply |
| Excluding roadmap documents from a commit without saying so | Include `docs/<feature-slug>/` files or ask which files to include |
| Imperative or English-only subject | Use past tense and the user's language |
| Invented ticket number or attribution trailer | Read project config; omit trailers |
```

### `rules/skills/verification-before-completion.md`

```markdown
# Verification Before Completion

**Required sub-skill:** invoke `superpowers:verification-before-completion` when claiming work is complete, fixed, or passing.

- Do not claim "tests pass" without fresh evidence: the basis is only the red/green runs actually performed on the current working tree during TDD (`rules/base/test-execution-policy.md`).
- No extra test runs are made to substantiate a completion claim: the full suite, whole e2e, build and lint are verified by the project's pre-push hook and the PR-stage CI, not by the agent. The native skill's "run the test command before the claim" step does not extend to the full set.
- Report explicitly: what was run in the loop and with what result, what was left to pre-push/CI, and remaining risks. State every failed or skipped run and why. Also state what was deliberately left out (options dropped at step 1 of `rules/base/minimal-change.md`).
```
