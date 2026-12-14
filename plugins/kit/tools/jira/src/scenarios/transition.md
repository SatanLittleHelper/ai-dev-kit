# Ручная проверка перехода в работу

Выполняйте из проекта с настроенным `jira.baseUrl`. Используйте тестовую задачу, у которой в текущем статусе доступен прямой переход в «В работе».

Целевой статус по умолчанию берётся из `JIRA_STATUS.IN_PROGRESS`. В меню Jira команда читает метку статуса назначения отдельно от названия действия. Для классического интерфейса без метки назначения можно задать точное имя действия.

1. Проверьте сессию командой `node <путь-к-jira>/cli/main.mts status`. При коде 2 выполните `login` и войдите в Jira в открытом окне.
2. Выполните `node <путь-к-jira>/cli/main.mts transition <ключ> --dry-run`. Проверьте карточку и меню в видимом Chrome, затем закройте окно. CLI возвращает `status: "dry-run"` и исходный статус. При наличии нескольких переходов в «В работе» настройте `jira.inProgressTransition` на точное имя нужного действия. Если целевой статус называется иначе, задайте `jira.inProgressStatus`.
3. Выполните `JIRA_HEADLESS=0 node <путь-к-jira>/cli/main.mts transition <ключ> --no-dry-run`. Проверьте, что CLI возвращает `status: "transitioned"`, URL тестовой задачи и фактический статус «В работе».
4. Повторите команду. Jira CLI возвращает `status: "already-in-progress"` с тем же ключом и оставляет карточку в том же статусе.
5. Для проверки `flow` запустите `flow start <ключ>`, затем `JIRA_HEADLESS=0 flow next --task <ключ> --no-dry-run`. После подтверждения Jira текущей становится стадия `spec`, в доказательстве стадии `in-progress` сохраняется URL карточки.


## Переход в «Тестирование» с назначением исполнителя

Нужна тестовая задача в статусе, из которого доступен переход в «Тестирование», и реальный email пользователя Jira.

1. Выполните `node <путь-к-jira>/cli/main.mts transition <ключ> --to testing --assignee <email> --dry-run`. В видимом окне проверьте, что переход «Тестирование» есть в меню. CLI возвращает `status: "dry-run"` и `assignee`.
2. Выполните `JIRA_HEADLESS=0 node <путь-к-jira>/cli/main.mts transition <ключ> --to testing --assignee <email> --no-dry-run`. Ожидается `status: "transitioned"`, `issueStatus: "Тестирование"`, а в карточке — исполнитель с этим email. Если Jira показывает в подсказках пользователя без email, поправьте предикат выбора в `src/scenarios/assign-issue.mts`.
3. Повторите команду. Ожидается `status: "already-in-testing"` и тот же исполнитель.
4. Укажите несуществующий email. Ожидается код 3, сообщение «значение … не найдено» и пометка, что статус уже изменён.

## Взятие в работу с назначением себя

Нужна тестовая задача не в «В работе».

1. Выполните `node <путь-к-jira>/cli/main.mts transition <ключ> --assignee-self --dry-run`. Поле `assignee` — ваш логин (из `AJS.params.loggedInUser` на странице карточки). Если поля нет или команда отказала, откройте консоль карточки и проверьте `window.AJS.params.loggedInUser`.
2. Выполните `JIRA_HEADLESS=0 node <путь-к-jira>/cli/main.mts transition <ключ> --assignee-self --no-dry-run`. Ожидается `status: "transitioned"` и исполнитель — вы.
3. Повторите команду. Ожидается `status: "already-in-progress"` и тот же исполнитель.

## Чтение карточки

Выполните `node <путь-к-jira>/cli/main.mts get <ключ>` на любой задаче. Ожидается одна строка JSON с `issueStatus`, совпадающим со статусом в карточке, и `assignee` — отображаемым именем исполнителя или `null` для неназначенной задачи. Если Jira показывает «Не назначен» иначе, чем перечислено в `UNASSIGNED` из `src/scenarios/get-issue.mts`, добавьте её вариант.

## Тип, автор и назначение автора

Селекторы `#type-val`, `#reporter-val [rel]` и `#created-val time[datetime]` проверены только на тестовой Jira.

1. Выполните `node <путь-к-jira>/cli/main.mts get <ключ бага>`. Ожидаются `issueType`, `isBug: true`, `reporter` с именем и логином и `createdAt`.
2. Выполните `node <путь-к-jira>/cli/main.mts transition <ключ> --to testing --assignee-reporter --dry-run`. Поле `assignee` — логин автора.
3. Повторите с `--no-dry-run` на тестовой задаче. Исполнитель в карточке — автор. Если в подсказках назначения логин не указан в скобках, поправьте предикат в `src/scenarios/assign-issue.mts`.
