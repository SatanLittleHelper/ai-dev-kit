# Настраиваемое согласование документов и ревью спецификаций

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Цель** — независимо управлять Plannotator и автоматическим ревью для каждого из трёх плановых документов и проверять спецификацию сайдкаром по умолчанию.

**Устройство** — Flow читает проектную политику через существующий загрузчик dev-conventions и применяет её между валидацией черновика и сохранением стадии. Автоматический и ручной маршруты используют один сохраняющий код. Вне Flow обязательное ревью описано одним правилом через общий CLI сайдкара.

**Стек** — Node.js 24, TypeScript `.mts`, `node:test`, общие Markdown-правила кита.

## Global Constraints

- Следовать `rules/base/minimal-change.md` и `docs/superpowers/specs/2026-12-08-document-approval-config-design.md`.
- Сохранять совместимость существующих файлов состояния Flow, полный текст плана, ручной режим по умолчанию и доставку для Claude Code, Codex и OpenCode.
- Обе настройки по умолчанию выключены. Стадии `spec`, `test-plan`, `plan` читают ключи `spec`, `testPlan`, `plan` соответственно. Совмещённый план целиком читает `plan` для обеих настроек.
- Настройка бэкенда проекта остаётся отдельной. В этой сессии проверку документов выполнять через профиль `opencode`.

## Тест-кейсы

Фикстуры используют временный корень и реальное состояние Flow. Заглушки нужны только для Plannotator и сайдкара, через интерфейс `Runners`. Файлы, хеши, конфиг и смена стадий проверяются через обычные функции Flow.

## R1 · Эффективная конфигурация
**U1 · Личный false восстанавливает показ спеки** [unit]
- Дано: проект включает skipPlannotator.spec, личный файл выставляет false
- Когда: Flow отправляет валидную спеку, ревью завершилось
- Тогда: запускается Plannotator
- Ловит: потерю приоритета личного слоя

## R2 · Ревью спецификации
**U2 · Спека сначала получает дизайн-ревью** [unit]
- Дано: спека с настройками по умолчанию и блокирующими замечаниями ревью
- Когда: Flow отправляет спеку
- Тогда: результат review-feedback, тип design, показ отсутствует
- Ловит: показ до ревью и неверный тип запроса

**U3 · Изменённый черновик проверяется снова** [unit]
- Дано: первую версию согласующим открыли, он прислал правки
- Когда: Flow отправляет изменённую спеку
- Тогда: ревью новой версии вызывается до нового показа
- Ловит: использование вердикта для старых байтов

## R3 · Сохранение без показа
**U4 · Автоматическое закрытие после успешного ревью** [unit]
- Дано: skipPlannotator.spec, сайдкар вернул NO_MAJOR_ISSUES
- Когда: Flow отправляет спеку
- Тогда: полный файл сохранён, стадия закрыта с хешем, сессия отсутствует
- Ловит: открытие браузера или отсутствие доказательства

**U5 · Блокирующий вердикт не закрывает стадию** [unit]
- Дано: skipPlannotator.spec, три итерации с блокирующим вердиктом
- Когда: Flow отправляет исправленный черновик
- Тогда: он проходит новый цикл, до чистого вердикта целевой файл отсутствует
- Ловит: принятие примечания вместо вердикта или невозможность продолжить

**U6 · Существующий целевой файл защищён** [unit]
- Дано: оба пропуска для спеки, целевой файл содержит отличный текст
- Когда: Flow отправляет валидный документ
- Тогда: Flow блокирует запись, исходный целевой файл и черновик доступны
- Ловит: перезапись чужого файла

**U7 · Восстановление более раннего документа разблокирует отправку** [unit]
- Дано: более ранняя спека менялась, что Flow уже зарегистрировал
- Когда: сначала отправляют тест-план, потом восстанавливают принятую версию спеки и повторяют
- Тогда: первая отправка заблокирована, вторая завершает стадию
- Ловит: обход сохранённой спеки и ложную блокировку восстановленной версии

## R4 · Ручные маршруты
**U8 · Отклонённая ручная сессия продолжает требовать показа** [unit]
- Дано: пользователь отклонил спеку в Plannotator
- Когда: включают skipPlannotator.spec и снова отправляют документ
- Тогда: запускается повторный ручной показ
- Ловит: принятие отклонённого документа при смене флага

## R5 · Независимый пропуск doc-review
**U9 · Пропуск ревью сохраняет ручной показ** [unit]
- Дано: skipDocReview.spec и обычный режим Plannotator
- Когда: Flow отправляет валидную спеку
- Тогда: сайдкар не вызывается, Plannotator запускается
- Ловит: скрытую зависимость от сайдкара

**U10 · Оба пропуска сохраняют проверку формата** [unit]
- Дано: оба пропуска для спеки, черновик пуст
- Когда: Flow отправляет его
- Тогда: формат блокирует запись
- Ловит: обход валидатора

**U11 · Пропуски тест-плана не применяются к спеке** [unit]
- Дано: оба пропуска только для testPlan
- Когда: Flow отправляет спеку
- Тогда: запускается дизайн-ревью, при успехе открывается Plannotator
- Ловит: глобальное применение флага стадии

**U12 · Запущенное ревью возвращает замечания после смены настроек** [unit]
- Дано: Flow уже запустил фоновое ревью новой спеки
- Когда: устанавливают оба пропуска для спеки и завершают ревью с замечаниями
- Тогда: wait возвращает review-feedback, явный повторный submit применяет оба пропуска
- Ловит: пропуск результата фонового задания

## Не покрываем

Реальные браузеры и сетевые обращения к провайдерам заменены заглушками в CLI-тестах. Правки Markdown проверяются чтением диффа и сверкой штатных маршрутов доставки.

### Task 1: Подключить политику документов к отправке Flow и общим правилам

**Test IDs:** U1, U2, U3, U4, U5, U6, U7, U8, U9, U10, U11, U12, U13, U14

**Files**

- Create: `plugins/kit/tools/flow/src/document-policy.mts`, `plugins/kit/tools/flow/src/document-finalization.mts`
- Test: `plugins/kit/tools/flow/test/document-policy.test.mts`, `review-loop.test.mts`, `approval.test.mts`, `submit.test.mts`, `wait.test.mts`, `history.test.mts`, `full-flow.test.mts` и `runners-support.mts` в той же папке
- Modify: `plugins/kit/tools/flow/src/submit.mts`, `review.mts`, `wait.mts`, `runners.mts`, `types.mts`, `format.mts`, `instructions.mts` в той же папке
- Modify: `rules/core.md`, `rules/codex.md`, `rules/orchestrator.md`, `rules/skills/document-approval.md`, `rules/skills/brainstorming.md`, `rules/skills/writing-test-plans.md`, `rules/skills/writing-plans.md`, `plugins/kit/skills/roadmap/references/batch-plan-validate.md`, `plugins/kit/skills/task-flow/SKILL.md`, `README.md`

**Interfaces**

- Consumes: `loadDevConventions` и `section` из `sidecar/src/config.mts`, существующие `validateDraft`, `fileHash`, `writePlanReview`, `selectPlanBlocks`, `writeState`.
- Produces: `documentPolicy(root, stage)`, общий `finalizeDocument(root, state, document, manualSession?, feedback?)`, тип ревью `design` для спеки и необязательные поля ответа `plannotatorSkipped: true`, `docReviewSkipped: true`.



- [ ] **Step 1: Добавить тесты отправки и зафиксировать ожидаемый красный прогон**

В `document-policy.test.mts` использовать такой набор входов и утверждений для основных сочетаний.

```ts
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { submitDraft } from '../src/submit.mts'
import { waitForDecision } from '../src/wait.mts'
import { readState } from '../src/store.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'
import { begin, tempRoot } from './support.mts'

const now = new Date(2026, 11, 8)
const spec = '# Спецификация\n\nОписание поведения системы для проверки.'
const converged = {
  iter: 1, max: 3, verdict: 'NO_MAJOR_ISSUES', converged: true,
  blocking: 0, reportPath: 'review.md', atCap: false,
}
const issues = { ...converged, verdict: 'ISSUES_REMAIN', converged: false, blocking: 1 }

function config(root: string, documents: object, local = false) {
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, '.claude', local ? 'dev-conventions.local.json' : 'dev-conventions.json'), JSON.stringify({ documents }))
}

function fixture() {
  const root = tempRoot()
  const id = 'A2'
  begin(root, id)
  seedRules(root)
  const draft = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, spec)
  const { runners, calls } = stubRunners({ review: [converged] })
  return { root, id, draft, runners, calls, submit: () => submitDraft({ root, cwd: root, id, runners, now }) }
}

test('U1: личный false восстанавливает показ спеки', () => {
  const { root, calls, submit } = fixture()
  config(root, { skipPlannotator: { spec: true } })
  config(root, { skipPlannotator: { spec: false } }, true)
  assert.equal(submit().result, 'pending')
  assert.equal(calls.plannotator.length, 1)
})

test('U2: замечания дизайн-ревью предшествуют показу спеки', () => {
  const { calls, runners, submit } = fixture()
  runners.review.run = options => { calls.review.push(options); return issues }
  assert.equal(submit().result, 'review-feedback')
  assert.deepEqual(calls.review.map(({ type }) => type), ['design'])
  assert.equal(calls.plannotator.length, 0)
})

test('U4: сохранённая спека имеет хеш, а Plannotator не запускается', () => {
  const { root, id, calls, submit } = fixture()
  config(root, { skipPlannotator: { spec: true } })
  const response = submit()
  assert.equal(response.result, 'approved')
  if (response.result !== 'approved') return
  const state = readState(root, id)
  assert.equal(readFileSync(resolve(root, response.target), 'utf8'), spec)
  assert.ok(state?.stages.find(stage => stage.name === 'spec')?.hash)
  assert.equal(state?.session, undefined)
  assert.equal(calls.plannotator.length, 0)
})

test('U9: при пропуске ревью открывается ручной показ', () => {
  const { root, calls, submit } = fixture()
  config(root, { skipDocReview: { spec: true } }, true)
  assert.equal(submit().result, 'pending')
  assert.equal(calls.review.length, 0)
  assert.equal(calls.plannotator.length, 1)
})

test('U10: невалидный черновик нельзя сохранить с обоими пропусками', () => {
  const { root, draft, calls, submit } = fixture()
  config(root, { skipDocReview: { spec: true }, skipPlannotator: { spec: true } })
  writeFileSync(draft, '')
  assert.equal(submit().result, 'blocked')
  assert.equal(calls.plannotator.length + calls.review.length, 0)
})

test('U11: пропуски тест-плана не применяются к спеке', () => {
  const { root, calls, submit } = fixture()
  config(root, { skipDocReview: { testPlan: true }, skipPlannotator: { testPlan: true } })
  assert.equal(submit().result, 'pending')
  assert.deepEqual(calls.review.map(({ type }) => type), ['design'])
  assert.equal(calls.plannotator.length, 1)
})

test('U12: wait обрабатывает замечания уже запущенного ревью', () => {
  const { root, id, runners, calls, submit } = fixture()
  runners.review.start = () => 'design-job'
  runners.review.wait = () => issues
  assert.equal(submit().result, 'pending')
  config(root, { skipDocReview: { spec: true }, skipPlannotator: { spec: true } })
  const result = waitForDecision({ root, id, timeoutMs: 0, runners, now })
  assert.equal(result.result, 'review-feedback')
  assert.equal(submit().result, 'approved')
  assert.equal(calls.plannotator.length, 0)
})
```

U3 и U8 используют настоящий файл результата из `calls.plannotator`: записать JSON `{ decision: 'annotated', feedback: 'Уточнить поведение' }` или `{ decision: 'dismissed' }`, выполнить `waitForDecision`, снова отправить и проверить число вызовов. U5 использует очередь из трёх `issues`, где у последнего `iter: 3, atCap: true`, и успешной четвёртой выдачи для изменившегося черновика. U6 использует `targetPath(readState(root, id)!, 'spec', now)` и сравнивает байты до/после. U7 использует `closeThrough(root, id, 'spec')`, сохраняет принятые байты, подменяет текст, выполняет отправку валидного тест-плана, восстанавливает байты и повторяет отправку. Старый U24 заменить тестом дизайн-ревью. Для остальных существующих тестов, где путь по умолчанию должен пройти ревью, добавить проверяемые заглушки и `seedRules`; ожидаемые ручные решения оставить без изменения.

U13 закрывает разрыв покрытия авто-сохранения `plan`: при `skipPlannotator.plan` и `skipDocReview.plan` отправить совмещённый черновик с обоими разделами (реализация плюс «## Тест-кейсы»), дождаться `approved` и утверждать, что сохранённый целевой файл побайтово равен исходному черновику (полный текст, а не выборка `selectPlanBlocks`), со ссылкой на Global Constraints «полный текст плана». U14 — негативный кейс привязки версии для неразмеченных стадий: довести ревью спеки или тест-плана до `exhausted`, добавить блок «Не сошлись» между `<!-- plan-review:disagreement -->` и `<!-- plan-review-disagreement:end -->` к **изменённому** телу и утверждать `blocked` (хеш остального текста не совпал); тот же блок к неизменённому телу возвращает `{}` и закрывает стадию.

```bash
node --test plugins/kit/tools/flow/test/document-policy.test.mts plugins/kit/tools/flow/test/review-loop.test.mts
```

Ожидаемый красный результат — U2 и U11 не видят дизайн-ревью, U4 и U9 получают прежний маршрут, U12 не получает итог фонового дизайн-ревью.



- [ ] **Step 2: Прочитать политику, привязать ревью к версии и расширить тип design**

Сопоставление ключей держать в одном месте, переиспользуя merge сайдкара.

```ts
import { loadDevConventions, section } from '../../sidecar/src/config.mts'
import type { DocumentStageName } from './stages.mts'

const keys = { spec: 'spec', 'test-plan': 'testPlan', plan: 'plan' } as const
export type ReviewedStage = keyof typeof keys
export const isReviewedStage = (stage: DocumentStageName): stage is ReviewedStage => stage !== 'diagnosis'

function enabled(value: unknown, key: string): boolean {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, key) &&
    (value as Record<string, unknown>)[key] === true
}

export function documentPolicy(root: string, stage: ReviewedStage) {
  const documents = section(loadDevConventions(root), 'documents')
  const key = keys[stage]
  return {
    skipPlannotator: enabled(documents.skipPlannotator, key),
    skipDocReview: enabled(documents.skipDocReview, key),
  }
}
```

В `runners.mts` расширить `ReviewOptions.type` до `'design' | 'test-plan' | 'plan'`. В `review.mts` заменить тип стадии с двух значений на `ReviewedStage` и передать `type: stage === 'spec' ? 'design' : stage`. Для спеки после `loadRules(root, stage, detectStacks(root))` передать пути правил и фокус на границах, проверяемости и непротиворечивости требований. Не включать фразу «Спеки нет» в её промпт.

```ts
const staleDone = saved?.status === 'done' && saved.draftHash !== hash
const progress = saved?.draft === draft && !staleDone ? saved : undefined
```

Для `exhausted` ручная ветка принимает исходный текст с добавленным блоком «Не сошлись» только при совпадении хеша остального текста. Для неразмеченного Markdown использовать явный закрывающий комментарий `<!-- plan-review-disagreement:end -->` и удалять только добавленный префикс либо блок после заголовка; для размеченного плана сохранить существующий механизм. Ручному режиму и автоматическому режиму передавать `requireConvergence` от фактического маршрута показа. При `requireConvergence` неизменённый исчерпанный черновик возвращает `blocked`, а изменившийся текст без блока разногласий очищает состояние цикла и запускает новое ревью. При расхождении хешей на пути `finishing` вернуть отказ для всех трёх стадий. При `ISSUES_REMAIN` на лимите указывать разрешённый следующий шаг по режиму.

- [ ] **Step 3: Применить настройки в submit/wait и использовать единое сохранение**

В `submit.mts` после проверки существующей ручной сессии определить политику и снять хеш до валидации. После неё сверить хеш. Продолжение работы из `wait` проходит ту же ветку, а сохранение принимает проверенный хеш.

```ts
const sameManualStage = session?.stage === stage
const skipPlannotator = policy.skipPlannotator && !sameManualStage
const hasBackgroundReview = state.reviews?.[stage]?.status === 'waiting'
const skipDocReview = policy.skipDocReview && !reviewJobId && !hasBackgroundReview
```

Читать конфиг только для `isReviewedStage(stage)`, ошибки JSON возвращать как `blocked` с указанием файла. После `validateDraft` для плана с пропуском показа вызвать `selectPlanBlocks` с `[IMPLEMENTATION_LABEL]` для проверки разметки. Возвращаемую выборку отбросить и сохранять только полные байты исходного файла после сравнения хешей. Для каждой стадии вызвать `reviewDraft`, когда требуется ревью. Проверить соответствие проверенного хеша сразу после ревью и при захвате ручной копии. В `wait.mts` добавить `spec` в раннюю ветку ожидания сайдкара и передавать существующий `reviewJobId` в продолжение. Открытая ручная сессия возвращает прежний `pending`; при ответе и при неопределённом исходе у неё сохраняется ручной маршрут.

Общий сохраняющий код вынести из `wait.mts` в `document-finalization.mts`. Поля снимка и сигнатура:

```ts
type DocumentSnapshot = Pick<Session, 'draft' | 'draftHash' | 'target' | 'reviewView'> & {
  stage: DocumentStageName
}
export function finalizeDocument(
  root: string, state: TaskState, doc: DocumentSnapshot, manualSession?: Session, feedback?: string,
): FlowResponse
```

Перенести проверки путей, хеша, целевого файла, атомарную запись, сохранение `evidence`/хеша, обработку диагноза, историю и удаление черновика из существующего `finalize`. Перенести туда же `requireActualization`, `removeApprovedDraft`, конструктор результата `approved` и общий ответ `staleDraft`. Новый модуль входит в зависимости `submit` и `wait` и сам их не импортирует. При переданной `manualSession` сохранить обновление статуса, замечания и освобождение копии. При автоматическом вызове объект `Session` не создавать. До автоматической записи проверить ранние документы с drift по фактическим хешам; если записанный и текущий хеши опять совпадают, удалить восстановленные записи из `drift` при успешном сохранении. При реальном расхождении вернуть `blocked` с путём файла. При успешном результате автоматическая ветка добавляет `plannotatorSkipped: true`. Включить `docReviewSkipped: true` в результат при пропуске обязательного ревью; для ручной ветки передать признак из `Session` до `flow wait`. В `format.mts` отобразить фактическое основание закрытия стадии. Для ручного ревью кода оставить `finalizeReview` в `wait.mts`.

- [ ] **Step 4: Обновить общие инструкции и документацию настройки**

В README добавить пример объединяемого конфига:

```json
{
  "documents": {
    "skipPlannotator": { "spec": false, "testPlan": true, "plan": false },
    "skipDocReview": { "spec": false, "testPlan": false, "plan": true }
  }
}
```

Под примером описать приоритет личного конфига, включённое по умолчанию дизайн-ревью, четыре комбинации и ключ `plan` для совмещённого плана. Ни одно значение не включать в самих проектах по умолчанию. В рабочем пакете `instructions.mts` и skill `task-flow` описать `approved` без сессии и правило `wait` только после `pending`.

В общих правилах вне Flow читать `documents.skipDocReview.<ключ>` из объединённого конфига. При значении true пропускать обязательный цикл, сохраняя проверку черновика и ручной показ. При остальных значениях хост запускает `sidecar review next <draft> --type=<design|test-plan|plan> --max=3 --agent=<host>`, ждёт фоновый ответ при наличии id, обрабатывает замечания, выполняет `record-iteration` и `finish`. В `brainstorming.md` направить спеку через дизайн-ревью до первого и повторного показа. В `writing-test-plans.md` и `writing-plans.md` направить оба плана и совмещённый план в общее правило. В фазе 2 пакетного согласования запускать проверку изменённой спеки после уточнений, перед показом. В `core.md`, `orchestrator.md` и `codex.md` привести ссылки к одному правилу вне Flow и удержать требование дождаться Plannotator, когда показ запущен.



- [ ] **Step 5: Повторить целевой прогон**

```bash
node --test plugins/kit/tools/flow/test/document-policy.test.mts plugins/kit/tools/flow/test/review-loop.test.mts
```

Ожидается зелёный прогон всех целевых случаев. Проверить вывод каждого случая, чтобы тесты новой ветки действительно запустились.



- [ ] **Step 6: Проверить Flow и доставку правил**

```bash
node --test 'plugins/kit/tools/flow/test/*.test.mts' 'plugins/kit/tools/sidecar/test/*.test.mts' 'plugins/kit/tools/kit/test/*.test.mts' 'tests/*.test.mjs' 'defaults/*.test.cjs'
git diff --check
```

В среде с запретом вложенной macOS-песочницы выполнять прогон с разрешением на запуск `sandbox-exec`. У репозитория нет отдельного build/lint. Проверить общий Flow под `--agent claude`, `--agent codex` и `--agent opencode` с подменяемыми внешними командами. Сверить общие правила и адаптации, которые реально получают все три хоста, и результаты ревью в тестовом прогоне. Удалить временные документы задачи после проверки по правилам артефактов кита.

