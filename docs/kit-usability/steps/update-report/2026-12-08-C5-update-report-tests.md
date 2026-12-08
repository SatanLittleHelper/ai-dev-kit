# C5. Тест-план: отчёт о результате обновления

## Спека и цель

Спека: `docs/kit-usability/steps/update-report/2026-12-08-update-report-design.md`. Цель: behavior-кейсы обогащённого `UpdateReport` — атрибуция компонентов через `runSteps`, `remaining`/починки, `restartAgents`, завершение повтором, невзломанные legacy-поля.

[уточнение к спеке (её point-1 противоречит себе: «skipped — канал не выбран» vs «компоненты вне выбранных каналов не появляются»; решение — последнее сильнее): компонент невыбранного канала в `components` НЕ появляется (канал absent = область отчёта); статус `skipped` остаётся для warn/skipped-исходов и disabled **внутри выбранных** каналов. Правка спеки — после approved этого документа, через `flow`.]

Слой: unit на `node --test plugins/kit/tools/kit/test/update-report.test.mts` (фикстуры `update-support.project()` с реестром C4-era + fake-раннер: `plugin update/install/add`/`marketplace`/`show <before>:registry`/`log`/`merge-base`; git-роутинг по argv как в `update-preview.test.mts`).

## Требования и кейсы

## R1 · Компоненты из атрибуции

**U1 · claude+codex успех: updated per-component из ok-шагов, remaining пуст, result ok**  [unit]
- Дано: каналы claude+codex; `plugin update <kit@…>`/`<quick-actions@…>`/`plugin add <pr-flow@…>` — все код 0; `show <before>:registry` == после (дифф пуст) — модель не diff-гейтится
- Когда: `kit update --from-sha ...`
- Тогда: в `components` — id kit/quick-actions/pr-flow c канал-статусами `updated` (per-attributed ok); `remaining: []`; `result: ok` (код 0)
- Ловит: отчёт, где за каналы отвечает один агрегатный ok без лиц

**U2 · одна команда канала упала: failed per-компонент с subset-починкой, сосед依旧 updated**  [unit]
- Дано: как U1, но `codex plugin add pr-flow@ai-dev-kit` → код 1
- Когда: update
- Тогда: pr-flow `failed` + reason + `fix` `kit install pr-flow --agents codex`; kit/quick-actions — `updated`; `remaining` содержит fix; `result: failed` (код 1); в legacy `steps` шаг `codex-plugins` failed
- Ловит: ложное «весь канал упал»/«весь канал ок» — ровно то, ради чего транспорт

**U3 · канал не выбран → в блоке нет ни одной строки этого канала; legacy шаг skipped**  [unit]
- Дано: agents только claude
- Тогда: в `components` нет ни одной записи с `channel:codex` (канал absent = вне области — уточнение выше), claude-строки на месте; legacy `steps`: `codex-plugins` `skipped`
- Когда: `kit update --from-sha`
- Ловит: разрастание блока невыбранным шумом и поломку шагов-регрессий

**U4 · disabled в выбранном канале = skipped, шага нет**  [unit]
- Дано: claude-канал, pr-flow `delivery:{claude:false}` в реестре before И after, `enabledPlugins` без него
- Когда: update
- Тогда: pr-flow со статусом `skipped` (в выбранном канале), CLI-шага нет, код 0
- Ловит: путаницу disabled↔failed

**U5 · файловая фаза даёт updated opencode-компоненту без CLI-шагов**  [unit]
- Дано: agents claude+opencode; артефакты opencode-канала в фикстуре устарели (opencode.jsonc без kit-skills пути) → apply/written переписывает их; CLI-шагов opencode нет (`channelSteps` = [])
- Когда: `kit update --from-sha`
- Тогда: opencode-компоненты со статусом `updated` через канал-уровневое сопоставление (записанный путь ∈ артефакты канала — уточнение по согласованному плану); codex-строк в блоке нет (канал не выбран); `restartAgents` без opencode
- Ловит: пустой блок для каналов без CLI (спека обещает артефакт-проецию вторым источником)

## R2 · Завершение повтором

**U6 · run1 failed → run2 ok: та же компонента становится updated, remaining пустеет**  [unit]
- Дано: прогон U2; затем повтор с починенным стабом (add → 0)
- Когда: второй `kit update --from-sha`
- Тогда: `result: ok` (0), `components` pr-flow `updated`, `remaining: []`; `steps` без failed; текст содержит «Перезапустите: claude, codex» (оба restart-плана успешны, порядок — AGENTS)
- Ловит: «завершение не видно в отчёте» — прямой критерий приёмки

## workflow / remaining / тексты

**U7 · workflow: применённый диапазон, cap-текст; old-объект недоступен → note, компоненты живы**  [unit]
- Дано: (а) `merge-base`=before, `log` отдаёт name-only блоки с путями `rules/core.md` (значим) и `README` (нет); (б) второй прогон: `show <before>:…` (old-объект читается ПОСЛЕ применения, только для workflow-контекста — в apply() раннего чтения нет) → код 128
- Когда: update (оба прогона)
- Тогда: (а) `workflow.significant == ['<subject с rules-путём>']`, `rewritten` отсутствует/false; текст — cap-слайс с «и ещё» при >5; (б) `workflow.note` про историю, `components` из атрибуции каналов полные (old-объект на них не влияет), коды без изменений
- Ловит: потерю «какие правила затронуло» и падение отчёта на shallow

**U8 · `--text` без дублей, с приоритетом restartAgents и шапкой результата**  [unit]
- Дано: прогон U2 (есть failed-компонент с subset-починкой) И успешный claude+codex-прогон; `restartAgents` непустой
- Когда: `kit update --text` (оба)
- Тогда: оба начинаются с шапки `результат:`; ровно одна строка «Перезапустите: …» (legacy-строка «перезапустите агента…» не печатается рядом — подавляется при restartAgents); в failed-прогоне строка `kit install pr-flow --agents codex` встречается ровно один раз (между блоками «не удалось» и «осталось сделать» — дедуп per спеке R3); порядок секций по спеке R3
- Ловит: двойные подсказки и кашу секций

## R1-совместимость

**U9 · legacy-поля не сломаны: шаг-ids, warnings, skipped.reason, restartRequired — прежние**  [unit]
- Дано: прогон U1 и прогон с упавшим `dependencies/install.sh` (шаг failed, остальные ок)
- Когда: `kit update --from-sha` (оба прогона)
- Тогда: `steps[].id` последовательность равна до-C5 (submodule, agents-md, claude-plugins, codex-plugins, opencode, hooks, dependencies, dev-conventions, format); у успеха с stderr-шумом warnings несут строки stderr (как `execute`), у failed-зависимости reason содержит код; `restartRequired` true при успехе plugin-планов; `addedPlugins`/`changedFiles`/`submodule` формы не изменились
- Ловит: тихий контракт-брейк UpdateReport, которого док боится больше всего

**U10 · codex marketplace upgrade не фатален (prepare-warn сохранён транспортом)**  [unit]
- Дано: `codex plugin marketplace upgrade ai-dev-kit` → код 1, plugin add'ы — код 0
- Когда: update
- Тогда: шаг `codex-plugins` не failed (warn: `warnings` непуст), `components` — `updated`, `result: ok` (код 0); в журнале вызов upgrade без onFail.warn не теряется (assert warning-поля, не internal argv)
- Ловит: fatal-регрессию, запрещённую спекой (iter4-2)

## Не покрываем

| Что | Почему |
|---|---|
| Реальный git/субмодуль (fetch/pull), живые claude/codex CLI | контракт — журнал вызовов (стабы) |
| `componentsNote` | единственная причина (все канал-планы не выполнялись) в update-потоке недостижима при непустом agents; защитное поле — по чтению кода |
| shallow-реальные сценарии (`git show` miss без сети) | (U7б) эмулирует кодом ошибку 128 — поведение покрыто |

## Сигналы дизайна

- U2 требует, чтобы `runSteps`-транспорт различал, какая команда к какому id: argv-атрибуция = `ownedId` C3 — если канал эмитит несколько `plugin update <a> <b>` в одной команде (не в нашем argv-профиле) — сбой атрибуции; план обязан оставить по одному id на argv (фактически так в `channelSteps`).
