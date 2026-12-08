---
name: update-ai-dev-kit
description: Use when the user wants to bring this project's ai-dev-kit up to date — rules (the .claude/ai-dev-kit submodule and its generated AGENTS.md), the kit plugins (skills, mods, stack best-practices) including newly published ones, and workflow dependencies. Explicit triggers include «обнови скиллы» / «обнови правила» / «обнови кит» / "update skills" / "update rules" / "update ai-dev-kit".
---

# Update AI Dev Kit

Обновление целиком выполняет команда `kit update`: submodule кита, плагины, хуки, зависимости и значения по умолчанию. Любой триггер («обнови скиллы», «обнови правила», «обнови кит») разрешает обновить и объявленные внешние зависимости.

В проектах с подключённым OpenCode обновление регистрирует адаптер pr-flow. Флаг `--no-buttons` установщика OpenCode отключает только кнопки TUI.

## Порядок

0. Если нужно сначала показать, что изменится, без применения (версии, изменения компонентов и workflow, `nextCommand`):
   ```
   node <base>/../../tools/kit/cli/main.mts update --preview [--text]
   ```
   Отчёт `--preview` ничего не применяет; применение — пункт 1 ниже.
   Вернуть версию до последнего обновления — `update --rollback`; сначала покажите план: `update --rollback --preview`. Откат запускайте только по просьбе пользователя.
1. Запустите из проекта, где `<base>` — «Base directory for this skill». Обновление идёт долго и печатает отчёт только в конце: дайте команде не меньше 10 минут.
   ```
   node <base>/../../tools/kit/cli/main.mts update
   ```
2. Ответ `needs-input`: задайте вопрос из поля `question` с вариантами из `agents` (по умолчанию все, пользователь отмечает, кого исключить) и запустите команду снова с `--agents <список через запятую>`. Так же передайте `--agents`, если пользователь просит изменить состав. Если `kit.agents` задан в `.claude/dev-conventions.local.json`, на следующих запусках победит он: предупредите об этом.
3. Ответ `blocked`: передайте `reason` и остановитесь.
4. Перескажите отчёт: что обновлено (`submodule`, `steps`), что добавлено (`addedPlugins`, строки `added …` шага `dev-conventions`), что пропущено и почему, что не удалось (с выводом команды) и предупреждения. Результат `failed` не выдавайте за успех.
5. Передайте действия, которые команда выполнить не может:
   - если нужный CLI не найден или не прошли внешние зависимости, предложить установку по `rules/base/workflow-dependencies.md`;
   - перезапустить агента, если `restartRequired`;
   - одобрить новые или изменённые хуки, если об этом сказано в выводе шагов;
   - если добавлен профиль `sidecar.profiles.local`, заполнить заглушки `YOUR-…` в `.claude/dev-conventions.json` и задать `LOCAL_LLM_API_KEY` в своём окружении.
6. В `changedFiles` может быть и посторонняя работа пользователя. Если среди них есть файлы, которые пишет кит (submodule, настройки агентов, `AGENTS.md`, `.claude/dev-conventions.json`), покажите только их и спросите про коммит (`rules/base/git-and-commits.md`). Без явной просьбы не коммитьте.
