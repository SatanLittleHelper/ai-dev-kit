# ai-dev-kit

Личный репозиторий dev-конвенций для работы с ИИ-агентом (Claude Code): часть контента — скиллы (в `plugins/kit/skills/`, поставляются плагином `kit` для Claude Code и Codex), часть — плоские файлы правил (`rules/`), не скиллы, подключаемые через `@import` в CLAUDE.md проекта.

## Быстрый старт

Нужны **Node.js 24+** и **git**.

**1. Подключить кит к проекту** (один раз на проект; из корня проекта):

```bash
curl -fsSL https://raw.githubusercontent.com/SatanLittleHelper/ai-dev-kit/main/setup.sh | bash
```

Скрипт добавит submodule `.claude/ai-dev-kit`, запишет импорт правил в `CLAUDE.md`, включит плагины и спросит, для каких агентов ставить кит. Коллеги, клонировавшие уже настроенный проект, готовят свою машину двумя командами (первая материализует submodule, если клонировали без `--recursive`):

```bash
git submodule update --init .claude/ai-dev-kit
node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts setup
```

Перезапустите агента (Claude Code), чтобы плагины загрузились.

**2. Проверить установку:**

```bash
kit() { node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts "$@"; }   # необязательная функция-алиас
kit doctor    # что не так и чем починить (коды: 0 ок, 1 есть ошибки, 2 команда не выполнилась)
kit status    # что и куда доставлено (записанное состояние)
```

Обновление: `kit update --preview` покажет изменения без применения, `kit update` применит, `kit update --rollback` вернёт версию до последнего обновления (план отката — с `--preview`). Откат не удаляет добавленное и не понижает версии внешних плагинов — это он перечисляет сам.

**3. Дать первую задачу.** Напишите агенту обычным языком — он сам вызовет нужный скилл/мод кита или настроенный workflow-плагин:

| Запрос | Что произойдёт |
|---|---|
| «возьми задачу <ключ Jira>» | полный цикл по стадиям `flow` (тикет → спека → план → реализация → ПР) |
| «давай подумаем над …» | `brainstorming`: согласованная спека через Plannotator |
| «построй роадмап для …» | `roadmap`: декомпозиция с чекпоинтами и оценками |
| «сделай ПР» | PR-flow: коммит, push, описание ПР по конвенциям |

Подробнее — [Памятка повседневных запросов](docs/daily-requests.md).

## Состав репозитория

### Скиллы (`plugins/kit/skills/`)

Каждый — папка с `SKILL.md` (описание триггера + логика/процесс с ветвлением):

| Скилл | Что делает |
|---|---|
| `plugins/kit/skills/ci-audit` | Показывает, что CI проекта проверяет на PR, чего не проверяет и что не подтверждено; ничего не меняет без согласия |
| `plugins/kit/skills/jira-writer` | Готовит русскоязычные черновики Jira-задач в Jira Wiki Markup (название, описание, критерии приёмки) для ручной вставки или создания задачи через `jira` CLI (Playwright, локальный профиль браузера, пробный запуск `--dry-run`); `jira draft lint` и `jira draft split` проверяют и разбирают черновик; комментирует и правит заголовок/описание существующих задач (`jira comment`, `jira edit`); черновик согласуется через Plannotator без Plan Mode |
| `plugins/kit/skills/roadmap` | Всё, что касается роадмапов — создание, продолжение, взятие чекпоинта, пакетная валидация шагов (см. `skills/roadmap/SKILL.md` и `skills/roadmap/references/`) |
| `plugins/kit/skills/scaffolding-nestjs-app` | Скаффолдинг нового NestJS-приложения по личным конвенциям |
| `plugins/kit/skills/testing-changes` | Ручное тестирование изменений ветки: анализ изменений и документов задачи, тест-план (пишется и сохраняется без согласования), запуск всех приложений проекта, тесты (`curl`, Playwright, веб-версия Max), остановка запущенного; отчёт через Plannotator только при провалах, замечаниях или пропусках (подробности — по проваленным, затем по замечаниям); проектные настройки читаются из блока `testing` в `.claude/dev-conventions.json` |
| `plugins/kit/skills/sidecar-implement` | Делегирует реализацию утверждённого плана одной долгой сессии настроенного сайдкара (`codex` \| `claude` \| `opencode`; workspace-write, без git): Claude берёт на себя установки и red/green-проверки через handoff; финальный полный прогон сборки и тестов не запускается — набор выполняет CI на этапе PR. Бэкенд и модель выбираются профилем из блока `sidecar` в `.claude/dev-conventions.json` (общем с `doc-review`): `codex` по умолчанию или `local` — своя OpenAI-совместимая модель (оба профиля `setup.sh` и `update-ai-dev-kit` прописывают сами, секретов там нет — только имя переменной `LOCAL_LLM_API_KEY`) |
| `plugins/kit/skills/doc-review` | Автоматический цикл ревью документов (дизайн или план) через сайдкара: он только читает и пишет отчёт, правки вносит Claude, цикл идёт до вердикта `NO_MAJOR_ISSUES`. Бэкенд и модель выбираются тем же блоком `sidecar` (профиль роли `review`), поэтому ревью может делать и собственная модель |
| `plugins/kit/skills/update-ai-dev-kit` | Приводит проект к актуальному состоянию кита одной командой: обновляет rules-submodule (и `AGENTS.md`, если подключён Codex), плагины кита (скиллы, моды, стековые best-practices), **включает новые**, появившиеся в репозитории |

**Правило проекта:** новый скилл — просто папка в `plugins/kit/skills/` с `SKILL.md` (`name` равен имени папки; `tests/layout.test.mjs` это проверяет). Регистрировать его нигде не нужно: он попадёт в плагин `kit` автоматически. Скиллы вызываются как `kit:<имя>`.

### Моды (`mods/`)

Плагины Claude Code с UI и хуками (TypeScript), перечислены в `.claude-plugin/marketplace.json`. `setup.sh` включает их в `.claude/settings.json` проекта (`extraKnownMarketplaces` + `enabledPlugins`), поэтому они появляются у всех, кто открывает проект и доверяет папке.

| Мод | Что делает |
|---|---|
| `mods/quick-actions` | Кнопки над промптом: `PR dashboard` (запускает `kit:forgejo-pr-dashboard`) и `Roadmap` (запускает `kit:roadmap`). Нажатие мышью работает в полноэкранном режиме (`/tui fullscreen`), иначе — `ctrl+x`, `Tab`, `d` / `r` |

`setup.sh` (через `mods/install-mods.sh`) устанавливает `quick-actions` в каждом проекте командой `claude plugin install quick-actions@ai-dev-kit --scope project`. На каждой машине достаточно один раз запустить `setup.sh` или выполнить эту команду вручную.

Ручная установка без `setup.sh` (личная, в user-scope):

```
/plugin install quick-actions --marketplace SatanLittleHelper/ai-dev-kit
```

**Правило проекта:** единственный источник состава — реестр `registry/components.json`; `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`, `opencode.jsonc` и строка `BASE_PLUGINS` в `setup.sh` генерируются (`kit generate`) и сторожатся паритет-гейтом (`kit registry validate`). Новую запись добавляйте в реестр, а не в манифесты. Проверки (те же, что в CI): `kit registry validate`, `claude plugin validate .`, `claude plugin validate plugins/kit`, `claude plugin validate mods/quick-actions`, `claude plugin test plugins/kit`, `claude plugin test mods/quick-actions`.

### PR-flow

**Плагин `kit` доставляет хуки Claude Code и Codex.** Когда вы просите «сделай ПР», PR-flow добавляет в промпт инструкции потока (коммит, push, ПР через Forgejo CLI или `gh`). Он блокирует `git commit` в trunk, а перед созданием ПР (`gh pr create` или POST на `/pulls`) проверяет, что в описании есть строка `**Серьёзность: <Лёгкие/Средние/Серьёзные/Критичные>** — причина` не ниже границы, посчитанной по диффу (миграции, auth, CI, конфиги, major-зависимости и т. п.), и раздел `## Что сделано`. При ошибке хук отклоняет команду и объясняет причину. Правила общие для Claude Code, Codex и OpenCode: ядро находится в `plugins/kit/tools/pr-flow`, хуки Claude Code и Codex в `plugins/kit/hooks/`, плагин OpenCode в `mods/pr-flow-opencode`. Для Forgejo нужен Node.js 24+.

**CI обязателен.** PR не создаётся, если в `HEAD` нет ни файла CI (`.github/workflows`, `.forgejo/workflows`, `.gitea/workflows`, `.gitlab-ci.yml`), ни объявления внешнего CI в `.claude/dev-conventions.json`: `{ "ci": { "external": "Jenkins: job app-pr" } }`. Кит проверяет только наличие CI, а не то, что он запускает. Полный набор (сборка, lint, тесты) выполняет CI; проверки проекта в `pre-push` необязательны, сам кит ставит туда только защиту стадий `flow`.

### Внешние зависимости workflow

`setup.sh` устанавливает официальные плагины **Superpowers** и **Plannotator** для Claude Code и CLI Plannotator. Общий реестр — `dependencies/plugins.json`; установка и обновление используют один скрипт:

```bash
bash .claude/ai-dev-kit/dependencies/install.sh
bash .claude/ai-dev-kit/dependencies/install.sh --update
```

Нужны Node.js, Git, Claude Code CLI и `curl` при скачивании CLI. Плагины включаются в проектном `.claude/settings.json`; существующие настройки и явные отключения (`false`) сохраняются. Каждый разработчик запускает установку на своей машине. После установки или обновления плагинов нужно перезапустить Claude Code.

Бинарник Plannotator устанавливается официальным установщиком `https://plannotator.ai/install.sh` с `--minimal`: интеграцию Claude обеспечивает проектный плагин. Другие агенты этим шагом не настраиваются. CLI должен быть доступен через `PATH` (обычно `~/.local/bin`); для проверки управляемой извне копии можно задать `AI_DEV_KIT_PLANNOTATOR_BIN` (это не меняет каталог официального установщика). Затенение установленного бинарника другой копией в `PATH` считается ошибкой. Plannotator обновляется по собственному циклу: `--update` не трогает ни его маркетплейс (репозиторий около 400 МБ, клонируется заново при каждом обновлении), ни плагин, ни бинарник — кит только следит, чтобы он был установлен.

`update-ai-dev-kit` вызывает этот скрипт с `--update` после обновления submodule. Ошибки не подавляются: установщик возвращает ненулевой код, и обновление должно явно сообщить о незавершённом шаге.

Если нужный плагин, мод `quick-actions`, скилл или CLI недоступен, агент называет зависимость, объясняет, какой шаг от неё зависит, и предлагает конкретную команду установки. Независимую работу можно продолжать; зависимый шаг ждёт установки либо явного решения пользователя обойтись без неё. Запись `enabledPlugins` сама по себе не доказывает, что мод загрузился.

**Codex подключается отдельно.** Генерация `AGENTS.md` переносит правила, но не устанавливает плагины Claude Code в Codex. Для Superpowers используется каталог плагинов Codex; полный официальный установщик Plannotator настраивает поддерживаемые интеграции обнаруженных агентов. См. [Superpowers](https://github.com/obra/superpowers) и [Plannotator](https://github.com/backnotprop/plannotator). Плагин `kit` доставляет в Codex навык `pr-flow` и хуки. После установки или обновления откройте новую сессию и проверьте доверие к хукам `kit` через `/hooks`. Codex запрашивает одобрение для новых или изменённых хуков. Для проверки описания PR нужен Node.js 24+. Хуки проверяют распознанные вызовы оболочки в локальном Codex. Навык запускает проверку нового PR и без доверенного хука. `quick-actions` требует Claude Code.

Проверка установщика без сетевых запросов и изменений пользовательских настроек: `node --test dependencies/install.test.cjs`.

### Значения по умолчанию для `.claude/dev-conventions.json` (`defaults/`)

`setup.sh` и `update-ai-dev-kit` запускают `bash .claude/ai-dev-kit/defaults/install-dev-conventions.sh`: он дописывает в `.claude/dev-conventions.json` значения кита из `defaults/dev-conventions.defaults.json`. Сейчас это блок `sidecar` с профилями бэкенда сайдкара: `codex` (как сейчас) и `local` (твоя OpenAI-совместимая модель: модель, ссылка, токен). Кит не знает твой сервер, поэтому в `local` лежат плейсхолдеры `YOUR-MODEL` и `https://YOUR-HOST/v1` — их надо заменить в проекте или в `.claude/dev-conventions.local.json` (личном оверрайде, который победляет по ключам рекурсивно и добавлен в gitignore, чтобы не коммитился); пока они на месте, профиль считается ненастроенным и в выбор не попадает. Сервер должен поддерживать Responses API (`/responses`) — «OpenAI-совместимый» этого не гарантирует, проверка — в `skills/sidecar-implement/SKILL.md`. Добавляются только отсутствующие ключи, существующие значения проекта не перезаписываются. **Секретов в файле нет**: профиль называет только переменную окружения `LOCAL_LLM_API_KEY`, токен каждый разработчик экспортирует в своём шелле сам. Профиль выбирают скиллы `doc-review` и `sidecar-implement`; какой использовать по умолчанию для каждого — задают `sidecar.review.profile` / `sidecar.implement.profile`.

Проверка: `node --test defaults/dev-conventions-install.test.cjs`.

### Сколько апрувов нужно для слияния

`{ "review": { "requiredApprovals": 2 } }` в `.claude/dev-conventions.json` (или в личном `.local.json`) — сколько апрувов нужно PR, чтобы `forgejo-pr-dashboard` и `forgejo-pr-feedback` считали его готовым к слиянию. Без ключа — 1; принимается целое число от 1. Апрув, который Forgejo сбросил из-за новых коммитов, всё равно засчитывается, если у апрувера нет открытых тредов, а замечания оставлял другой ревьюер (содержимое новых коммитов не проверяется). Защита ветки на сервере об этом не знает: если она отклонит `pr merge`, владелец репозитория может влить через `pr merge --no-approval`.

### Настройка согласования документов (`documents`)

Политика согласования плановых документов (`spec`, `test-plan`, `plan`) настраивается в `.claude/dev-conventions.json` проекта; личный `.claude/dev-conventions.local.json` переопределяет значения по ключам (победляет рекурсивно по каждому ключу). Ни одно значение не добавляется в проекты по умолчанию — оба пропуска выключены, поведение прежнее (показ в Plannotator).

```json
{
  "documents": {
    "skipPlannotator": { "spec": false, "testPlan": true, "plan": false },
    "skipDocReview": { "spec": false, "testPlan": false, "plan": true }
  }
}
```

- Включает пропуск только явное `true`; `false`, отсутствие ключа или стадия вне списка (`diagnosis`, ревью кода, пакетные документы роадмапа) оставляют обычный маршрут. Ключи `spec`/`testPlan`/`plan` соответствуют стадиям `spec`/`test-plan`/`plan`; совмещённый план (тест-кейсы секцией `## Тест-кейсы`) читает целиком ключ `plan`, потому что автоматическое ревью проверяет один документ.
- Ревью спеки сайдкаром (`--type=design`) включено по умолчанию: перед показом или сохранением `flow submit` прогоняет спеку через цикл из трёх итераций и возвращает замечания ревьюера автору, чтобы к пользователю текст доходил уже проверенным. После замечаний человека ревью не перезапускается до `approved`; после него агент предлагает пользователю повторное ревью и запускает его только с его согласия. Вне Flow обязательное ревью описано общим правилом `rules/skills/document-approval.md`.
- Четыре сочетания для одного вида документа: ревью+показ — обычная цепочка; ревью без показа — стадия закрывается автоматически только после вердикта `NO_MAJOR_ISSUES` (ответ `approved` с `plannotatorSkipped: true`); показ без ревью — только ручное согласование; оба пропуска — документ сохраняется сразу после проверки формата (`plannotatorSkipped` и `docReviewSkipped` в ответе). Пропуск ревью не отменяет ни проверку формата, ни возможность явно вызвать скилл `doc-review`.
- Внутри задачи настройку применяет `flow` (`flow submit`/`flow wait`); вне задачи — общее правило согласования и адаптации хостов. Открытая или отклонённая ручная сессия продолжает ручной показ даже после включения пропуска; смена конфига не прерывает запущенное фоновое ревью — его итог обработает `flow wait`.

### Правила (`rules/`)

Не скиллы — обычные markdown-файлы, организованы иерархически по тому же принципу, что личный конвенций-набор в `chatbot-platform` (`.claude/rules/{base,angular,nest,skills}`):

```
rules/
  RULES.md          # always-on агрегатор — единственная точка @import для проекта
  core.md           # компактные always-on guardrails
  orchestrator.md   # роутинг-таблица: что читать/вызывать для текущей ситуации
  base/             # универсальные правила + подробные on-demand правила
  skills/           # always-on/on-demand слой поверх superpowers:X / workflow
  angular/            # Angular-конвенции, по темам, on-demand
  nestjs/             # NestJS-конвенции, по темам, on-demand
```

**`rules/base/`** — универсальные правила и подробные on-demand правила:

| Файл | Что внутри |
|---|---|
| `naming.md` | Именование, порядок полей, `field!` только в DTO |
| `class-structure.md` | Порядок членов класса, деструктуризация 4+ параметров |
| `file-structure.md` | Когда выносить в `*.types.ts`/`*.constants.ts`/`*.helpers.ts`/`*.mapper.ts`, барели |
| `workflow-and-misc.md` | `let`+переприсваивание, magic numbers, язык документации (rules — English, docs — русский), комментарий как сигнал костыля |
| `testing.md` | **on-demand**: что покрывать тестами, стиль ассертов, tautology check |
| `test-execution-policy.md` | **on-demand**: TDD по умолчанию — кто и когда пишет тесты |
| `git-and-commits.md` | **on-demand**: ветки, коммиты, формат сообщения, тикет-префикс |
| `local-vs-shared.md` | on-demand. `*.local.md` vs обычный `*.md` |
| `artifacts-and-tmp.md` | on-demand. Куда класть планы/спеки/отчёты/логи |

**`rules/skills/`** — личный слой поверх стороннего workflow (`superpowers:X` или Plannotator):

| Файл | Группа | Что внутри |
|---|---|---|
| `brainstorming.md` | on-demand | Обёртка над `superpowers:brainstorming`: согласование через Plannotator без Plan Mode, триггер-фразы, куда сохранять дизайн-документ |
| `writing-test-plans.md` | on-demand | Этап A двухэтапного планирования: план тестов (что и зачем проверяет каждый тест, поведением и без кода; порядок unit → integration → e2e), валидация через скилл `doc-review` (`--type=test-plan`, сайдкар, максимум 3 итерации) до показа пользователю; пропускается, если нет тестируемых слоёв |
| `writing-plans.md` | on-demand | Этап B: обёртка над `superpowers:writing-plans`: детект стека → какие `rules/angular\|nestjs` подгрузить перед написанием плана; код тестов и реализация привязаны к тест-ID из плана тестов; черновик плана до показа пользователю валидируется через `doc-review --type=plan` (максимум 3 итерации) |
| `verification-before-completion.md` | on-demand | Требования к отчёту о проверке работы перед тем, как считать задачу выполненной |
| `executing-plans.md` | on-demand | Дисциплина исполнения уже написанного плана |
| `subagent-driven-development.md` | on-demand | Как делегировать задачи плана субагентам |
| `document-approval.md` | on-demand | Согласование документов (спека, план тестов, план, роадмап, черновик задачи) через Plannotator без native Plan Mode: черновик в `tmp/drafts/`, `plannotator annotate --gate --json` с историей версий, сохранение только после `approved` |
| `plannotator.md` | on-demand | Как вести себя вокруг долгоживущего процесса ревью в Plannotator |

**`rules/angular/`** и **`rules/nestjs/`** — on-demand, по одному файлу на тему (`di.md`, `component.md`, `repository.md`, `dto.md` и т.д.). Каждая директория начинается с `index.md` — краткая карта («какой файл про что»), не заменяет чтение конкретного файла и **не** является `@import`-агрегатором (см. ниже).

On-demand файлы отдельно импортировать не нужно — `rules/core.md` и `rules/orchestrator.md` (always-on) содержат обязательные guardrails и указывают, какой файл прочитать в конкретной ситуации.

**Важно про `@import` и `index.md`:** `@import` резолвится только внутри always-on цепочки, начинающейся от `rules/RULES.md` (то есть при первой загрузке CLAUDE.md проекта). Файл, до которого агент доходит через `Read` посреди сессии (это все on-demand файлы — `rules/angular/*`, `rules/nestjs/*`, `rules/skills/executing-plans.md` и т.д.), не разворачивает `@`-ссылки внутри себя — они останутся как обычный текст. Поэтому `angular/index.md`/`nestjs/index.md` — это таблица-подсказка «что где», а не `@import`-агрегатор: агент должен явно `Read` нужный файл темы по пути, а не рассчитывать, что чтение `index.md` подтянет остальное.

### Внешние зависимости: best-practices плагины

`rules/nestjs/index.md` и `rules/angular/index.md` начинаются с «REQUIRED SUB-SKILL: invoke `nestjs-best-practices:nestjs-best-practices`/`angular-best-practices:angular-best-practices` первым» — это скиллы внешних плагинов. Они подключены записями-ссылками в `.claude-plugin/marketplace.json` и `.agents/plugins/marketplace.json` (репозитории авторов без лицензии, поэтому не копируются в кит; закреплены по полному `sha`, обновление `sha` — осознанное изменение в ките). `setup.sh` включает их автоматически при обнаружении соответствующего стека; вручную:

```bash
bash .claude/ai-dev-kit/mods/install-mods.sh angular-best-practices   # или nestjs-best-practices
```

Если зависимость отсутствует, агент сообщает об этом и предлагает установку по `rules/base/workflow-dependencies.md`; без неё `rules/angular/`/`rules/nestjs/` реально дают только личный, более узкий слой конвенций, без базового общефреймворкового пласта, который эти best-practices скиллы должны были закрыть.

### Codex: `AGENTS.md` — отдельный механизм, не `@import`

`CLAUDE.md`'s `@import` — фича Claude Code; Codex её не поддерживает так же надёжно. Проверено эмпирически: Codex прочитал `@путь.md`-строку в `AGENTS.md` как обычный текст и подтянул содержимое только потому, что модель сама, по собственной инициативе, решила дополнительно прочитать файл — не потому, что `AGENTS.md` при загрузке разворачивает `@`-ссылки. На одной короткой ссылке модель угадывает; полагаться на это для always-on файлов `rules/RULES.md` ненадёжно.

Для Claude Code критические действия получают короткий always-on guardrail в `rules/core.md`, который требует прочитать подробное правило непосредственно перед действием. Это сохраняет строгую точку остановки при существенно меньшем постоянном контексте.

Поэтому для Codex — не копия `@import`-строк, а **генерируемый плоский блок**: `rules/build-agents-md.sh` инлайнит реальное содержимое всей always-on цепочки в маркированный блок внутри `AGENTS.md` проекта (`<!-- ai-dev-kit:rules:start -->` … `<!-- ai-dev-kit:rules:end -->`), не трогая остальное содержимое файла. Идемпотентно — повторный запуск просто заменяет блок.

После общих правил генератор добавляет адаптации из `rules/codex.md`. Они задают для Codex согласование спецификаций и планов в Plannotator с историей версий и диффом между правками, без обязательного переключения native Plan Mode. Этот файл не входит в импорты `rules/RULES.md` для Claude Code.

```bash
bash .claude/ai-dev-kit/rules/build-agents-md.sh
```

`setup.sh` (ниже) сам спрашивает при первом запуске, нужна ли поддержка Codex — если да, вызывает этот генератор сразу. Если решишь добавить это позже — просто вызови команду выше в любой момент.

## Подключение к проекту

### Общие настройки ESLint и Prettier

`kit install` и `kit update` доставляют настройки из submodule в `.shared-rules/` проекта. Закоммитьте эту директорию вместе с манифестом и конфигами: после checkout CI запускает линт без инициализации submodule. Не редактируйте управляемые файлы напрямую; при конфликте сохраните свои изменения, восстановите копию и повторите обновление. `kit install` и `kit update` сами подключают их: создают `eslint.config.mjs` и `prettier.config.mjs`, если их нет, а в существующий конфиг вставляют блоки между `// ai-dev-kit:imports:start|end` и `// ai-dev-kit:rules:start|end` — правила проекта остаются ниже и имеют приоритет. В монорепозитории корневой конфиг получает только базу, а каждое приложение — набор своего стека (Angular или NestJS) по его зависимостям. Конфиги в другой форме (`.js`, `.cjs`, `.ts`) и настройки Prettier в `.prettierrc` шаг не меняет, а перечисляет в отчёте со строкой для ручного добавления. Наборы кита поддерживают ESLint 9–10: если в `node_modules` стоит другая версия, шаг не записывает конфиги линтера и отдаёт по ним `manual` с командой установки. Зависимости он не ставит: недостающее выводится командой `npm install -D …`. Шаблоны `workspaces`, которые он не разбирает (например, `packages/*/apps/*`), попадают в отчёт отдельной строкой. Конфиги, `.shared-rules/` и манифест не входят в журнал отката `kit update --rollback`: после отката остаётся последняя доставленная копия, а очередное обновление синхронизирует её. Изменения видны в `git diff`. Ручное подключение ниже нужно только для таких случаев.

```bash
npm install -D eslint@10 typescript typescript-eslint prettier
```

В корневом `eslint.config.mjs` подключите базу и нужный набор для стека. Правила проекта добавляйте последними — они имеют приоритет:

```js
import { fileURLToPath } from 'node:url';
import { typescript } from './.shared-rules/configs/lint/typescript.mjs';
import { nestjs } from './.shared-rules/configs/lint/nestjs.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));

export default [
  ...typescript(root),
  ...nestjs(root),
  // Дополнительные правила проекта.
];
```

Для Angular вместо `nestjs` подключите `angular` из `configs/lint/angular.mjs` и установите `angular-eslint`; для Nx доступен `nx` из `configs/lint/nx.mjs` с зависимостью `@nx/eslint-plugin`. Настройки границ Nx остаются в конфиге проекта. В монорепозитории передавайте в фабрики корень, где установлены зависимости, даже если ESLint запускается из каталога приложения. Фабрики принимают необязательный второй параметр `{ ignores: [...] }` — glob-пути файлов, исключённых из наборов кита целиком: `...typescript(root, { ignores: ['**/legacy/**'] })`. Отдельные правила по-прежнему переопределяются блоком проекта ниже.

Базовый набор требует `interface` для прямых объектных типов и допускает композиции, например `type WithId<T> = T & { id: number }`, объединения и кортежи. Правило синтаксическое: `type Box<T> = { value: T }` тоже нужно записать через `interface`. Пересечение с объектным литералом без generic-параметров (`type Row = Base & { id: number }`) запрещает `kit/no-object-intersection`: вместо него пишут `interface Row extends Base`. Пересечения с примитивом (`string & { __brand: true }`) и с записанным на месте объединением разрешены. Правило не смотрит, что скрывается за ссылкой: если `Base` — объединение, расширить его интерфейсом нельзя; подавление такого места согласуется с пользователем, как любое другое. Набор также запрещает non-null assertion, суффикс `Interface` у типов, отдельные подавления TypeScript и четыре и более позиционных параметра у функций, методов и конструкторов. Автоматически пропускаются конструкторы декорированных классов и функции, где декоратор есть хотя бы у одного параметра; сигнатуры интерфейсов не проверяются, псевдо-параметр `this` не учитывается. Если сигнатуру задаёт фреймворк или библиотека (обработчик ошибок Express), используйте `// eslint-disable-next-line kit/max-params -- <какой API задаёт сигнатуру>`. Декорированный класс, который не создаётся DI-контейнером, линтер тоже пропускает, но текст правила его не освобождает. В `*.constants.ts` разрешены импорты, константы и простые выражения; функции, вызовы, классы и исполняемые выражения запрещены, включая вложенные. Эта проверка не гарантирует чистоту импортов или обращений к свойствам. Тесты и stories исключены из новых правил. Любое правило можно переопределить в конфиге проекта.

Базовый набор также требует объявлять `interface` и `type` только в `*.types.ts` (`kit/types-file-only`; исключения — `*.d.ts`, папки `api-interfaces`, `declare module` и `declare global`; тесты и stories эти три правила не проверяют), запрещает реэкспорт вне `index.ts` и `public-api.ts` (`kit/no-reexport`) и ручную работу с датами: `toISOString().slice/split/substring`, `split('T')`, `getDate/getMonth/getFullYear/getHours/getMinutes/getSeconds/getUTC*`, `padStart(2, …)` (`kit/no-manual-date`; хелперы и pipe дат исключены: файлы `*date*.helpers.ts`, `*date*.pipe.ts` и папки `date`, `dates`, `date-common`, `*-date`, `*-dates`). Набор Angular дополнительно проверяет шаблоны: строки списков и форм не привязываются к индексу, и `$index` не участвует в выражении `track` (`kit/no-template-index`), на элементе не больше трёх `[class.*]` (`kit/max-class-bindings`), `conditional-complexity` и `cyclomatic-complexity` — ошибки с порогом 4. Если конфиг проекта ниже задаёт те же правила сложности как `warn`, он их ослабит.

Prettier можно подключить из `prettier.config.mjs`:

```js
import config from './.shared-rules/configs/prettier.mjs';

export default { ...config };
```

Обновляйте правила командой `kit update` и проверяйте конфигурацию проекта в CI: обновление кита может добавить или изменить правила.

Для разработки самих настроек один раз установите небольшие тестовые зависимости командой `npm install --prefix tests/fixtures/lint-consumer --no-package-lock`. Проверки находятся в `tests/lint-*.test.mjs`. В NestJS scaffold общие правила добавляются к создаваемому конфигу, когда `.shared-rules` доступна в проекте; существующие конфиги он не заменяет.

### Быстрый способ — одна команда

```bash
curl -fsSL https://raw.githubusercontent.com/SatanLittleHelper/ai-dev-kit/main/setup.sh | bash
```

Запускается из корня проекта (внутри git-репозитория). Делает всё, что описано выше, за один проход: добавляет этот репозиторий как submodule, дописывает `@import`-строку в `CLAUDE.md`, регистрирует хуки в `.claude/settings.json` (`flow-guard` и `kit-sync` — см. ниже), убирает старые копии скиллов, установленные когда-то через `npx skills`, включает плагины кита (`kit` со скиллами и хуками PR-flow, мод `quick-actions` и — если в `package.json` есть `@angular/core`/`@nestjs/core` — соответствующий best-practices плагин) в `.claude/settings.json` проекта с `autoUpdate: true` и ставит их командой `claude plugin install … --scope project`, устанавливает официальные Superpowers и Plannotator с CLI, добавляет дефолтные профили Codex. **Спрашивает, нужна ли поддержка Codex**: если да — генерирует `AGENTS.md`, ставит плагины кита в Codex (`codex plugin marketplace add` + `codex plugin add`), включает их в `.codex/config.toml` и регистрирует хук в `.codex/hooks.json` (его нужно один раз одобрить в Codex через `/hooks`). **Спрашивает и про OpenCode**: если да — `mods/install-opencode.sh` (генерирует `AGENTS.md` и дописывает в `opencode.jsonc` источник скиллов + команды `/pr-dashboard`, `/roadmap` + плагин `pr-flow-opencode` + TUI-кнопки, они по умолчанию; отключение — `--no-buttons`). Безопасно перезапускать: каждый шаг пропускается, если уже сделан. Ничего не коммитит — итог смотреть через `git status` и коммитить самостоятельно.

### Защиты в трёх агентах

Что и чем защищено, перечислено в `registry/guards.json`; `kit registry validate` не пропустит подключаемый адаптером хук, которого там нет, а `kit doctor` предупреждает о выключенной защите. Сообщение коммита (одна строка, без подписей `Co-Authored-By` и `Claude-Session`) проверяет ядро PR-flow. В Claude Code проверку доставляет мод из `kit`, в Codex нужны включённый `kit` и одобренные хуки, в OpenCode её подключает `mods/pr-flow-opencode`. Отдельного переключателя PR-flow в Claude Code и Codex больше нет.

Существующие проекты получают изменения через `kit update`. Для диагностики PR-flow обновите сабмодуль командой `git submodule update --remote .claude/ai-dev-kit`. `kit doctor` читает реестр из сабмодуля проверяемого проекта, поэтому проверка поставки и подсказки по восстановлению PR-flow доступны с актуальным сабмодулем.

### Хук проверки кита (`kit-sync`)

SessionStart-хук `rules/hooks/kit-sync.js` лежит в submodule и регистрируется в `.claude/settings.json` (при Codex — и в `.codex/hooks.json`), поэтому работает даже тогда, когда плагин `kit` не установлен. Он может вывести подсказку (`systemMessage`) о состоянии сабмодуля, включённых плагинах или записях `skills-lock.json`. Подсказки зависят от того, какие данные удалось получить при открытии сессии. Сетевая проверка — с таймаутом 3 с и кешем на 6 часов; без сети хук молчит.

Вопрос про Codex читается из `/dev/tty`, не из stdin (stdin в `curl | bash` занят самим скриптом) — в среде без терминала (CI и т.п.) шаг просто пропускается с подсказкой, как вызвать генератор вручную позже.

### Вручную, по частям

**Скиллы.** Поставляются плагином `kit` (`plugins/kit/skills/<name>`), вызываются как `kit:<имя>`. Claude Code: `bash .claude/ai-dev-kit/mods/install-mods.sh kit`; Codex: `bash .claude/ai-dev-kit/mods/install-codex-plugins.sh kit`.

**OpenCode — отдельный канал, без модели плагинов Claude.** У OpenCode нет marketplace/`enabledPlugins`, поэтому до него китовые скиллы доходят не плагином, а явным указанием источника: `opencode.jsonc` проекта содержит `"skills": ["./.claude/ai-dev-kit/plugins/kit/skills"]` (OpenCode сканирует `SKILL.md` по поддиректориям). ID скилла там = имя папки, **без префикса `kit:`** (и без `superpowers:`) — как агенту резолвить имена, объясняет always-on раздел «Skill IDs across agents» в `rules/core.md`. Правила OpenCode читает из `AGENTS.md` (тот же генератор, что и для Codex). Всё это настраивает `bash .claude/ai-dev-kit/mods/install-opencode.sh` (идемпотентен; `setup.sh` спрашивает про OpenCode отдельным вопросом). Установщик всегда подключает плагин `mods/pr-flow-opencode` (инструкции на «сделай ПР», запрет коммита в trunk, проверка описания). Флаг `--no-buttons` отключает только кнопки. Быстрый запуск скиллов — команды `/pr-dashboard` и `/roadmap` (в `opencode.jsonc → commands`); кликабельные кнопки над промптом — TUI-плагин `mods/quick-actions-opencode`, подключается `install-opencode.sh` по умолчанию (отключение — `--no-buttons` или удалить запись из `opencode.jsonc → plugins`; грузится на старте OpenCode и хедлесс-средой не проверен).

Обновление идёт само: Claude Code проверяет marketplace после первого сообщения сессии (`autoUpdate: true`, применяется в следующей сессии или по `/reload-plugins`), Codex — при запуске. Версий нет: обновление определяется по SHA коммита. Сразу и всё вместе (включая submodule) — скилл `kit:update-ai-dev-kit` («обнови скиллы» / «обнови правила» / «обнови кит»). Записей скиллов кита в `skills-lock.json` больше нет; остатки старой установки убирает `bash .claude/ai-dev-kit/mods/migrate-legacy-skills.sh`.

**Правила.** Это не скиллы и не плагины, а обычные файлы. Подключаются через git submodule + один `@import` в CLAUDE.md проекта:

1. Добавить репозиторий как submodule:

   ```bash
   git submodule add git@github.com:SatanLittleHelper/ai-dev-kit.git .claude/ai-dev-kit
   ```

2. В проектном `CLAUDE.md` (не глобальном) добавить одну строку:

   ```
   @.claude/ai-dev-kit/rules/RULES.md
   ```

   Это рекурсивно подтянет компактный always-on-блок (`core`, `orchestrator`, `base/naming`, `base/class-structure`, `base/file-structure`, `base/workflow-and-misc`) одним импортом. Остальные правила читаются on-demand по роутеру.

3. On-demand файлы (`rules/angular/*.md`, `rules/nestjs/*.md`, `rules/base/local-vs-shared.md` и т.д.) отдельно импортировать не нужно — `rules/orchestrator.md` уже в контексте и сам укажет читать нужный по пути внутри submodule, когда придёт время (`Read .claude/ai-dev-kit/rules/nestjs/repository.md` и т.п.).

4. Обновление до последней версии репозитория:

   ```bash
   git submodule update --remote .claude/ai-dev-kit
   ```

   Если в проекте есть сгенерированный блок в `AGENTS.md` (Codex), перегенерировать его тем же шагом: `bash .claude/ai-dev-kit/rules/build-agents-md.sh` — `CLAUDE.md` ничего дополнительно делать не нужно, `@import` уже подхватывает новое содержимое сам. Скилл `update-ai-dev-kit` делает оба шага (submodule + `AGENTS.md`, если он ранее был сгенерирован) вместе со скиллами и модами одной командой.
