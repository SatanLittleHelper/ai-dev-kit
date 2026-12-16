<!-- plan-review:implementation -->
## Не сошлись

- **Существенное замечание:** пример `recover-plan` сначала вызывает `loadTask` вне блокировки, хотя общий план требует сначала выбрать задачу без записи. Ревьюер предлагает использовать `selectTask` до lock, а `loadTask` — только внутри. Я согласен: пример нужно поправить перед реализацией, иначе возможна гонка с записью состояния.
- **Тест сессий:** тест позднего ответа вручную задаёт новый путь и не доказывает, что реальный `submit` создаёт уникальный путь. Ревьюер предлагает создать обе сессии через Flow и проверить поздний ответ первой. Я согласен дополнить тест.
- **История C1:** тест проверяет статус ревью, но не сравнивает всю историю и остальные записи. Ревьюер предлагает сравнить их до восстановления и после повторного показа. Я согласен дополнить проверку.

<!-- plan-review-disagreement:end -->
# План: надёжное восстановление документов Flow

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Цель:** сохранять доказательства согласования при временной недоступности и предотвращать непоказываемые планы.

**Архитектура:** проверка доказательств отделена от подтверждённого сброса. Проверка разметки использует существующий парсер, а восстановление после ревью сравнивает содержимое с подтверждённой проверенной версией. Операции перехода и обработки ответа защищены блокировкой задачи.

**Технологии:** Node.js 24, TypeScript `.mts`, встроенный `node:test`.

## Global Constraints

- Применить `rules/base/minimal-change.md`; не добавлять внешних зависимостей.
- Следовать спецификации `docs/superpowers/specs/2026-12-16-flow-recovery-design.md` и тест-плану `docs/superpowers/plans/2026-12-16-flow-recovery-tests.md`.
- Не перезапускать C1; не менять её черновик и историю до безопасного восстановления по хешу.
- Доставить поведение в Claude Code, Codex и OpenCode.

## Карта файлов

- `plugins/kit/tools/flow/src/invalidate.mts`, `evidence.mts`, `task-access.mts`, `types.mts`: наблюдение доказательств и недоступность без потери состояния.
- `plugins/kit/tools/flow/src/guard.mts`, `wait.mts`, `restart.mts`, `flow.mts`, CLI: защита переходов, сессий и подтверждённого сброса.
- `plugins/kit/tools/flow/src/validate.mts`, `plan-review.mts`, `review.mts`, `submit.mts`: ранняя валидация и безопасное восстановление показа.
- `plugins/kit/tools/flow/test/`, `rules/hooks/`, `mods/flow-guard-opencode.test.mjs`: проверки поведения и путей доставки.

### Task 1: Сохранять согласование при недоступном файле

**Files:**
- Modify: `plugins/kit/tools/flow/src/invalidate.mts`, `plugins/kit/tools/flow/src/task-access.mts`, `plugins/kit/tools/flow/src/evidence.mts`, `plugins/kit/tools/flow/src/guard.mts`.
- Test: `plugins/kit/tools/flow/test/` и тесты адаптеров хуков.

**Test IDs:** U1, U2, U3, U4, U5, U11, U12, U20, U21, U24, U25, U30, U31, U32

- [ ] **Step 1: Тесты недоступности и защиты**

<!-- plan-review:end -->

<!-- plan-review:tests -->

В `plugins/kit/tools/flow/test/invalidation.test.mts` заменить тест U25 на следующий; добавить `expectBlocked` в импорт из `support.mts`, `fs` из `node:fs` и `mock` из `node:test`:

```ts
test('U1: отсутствие спеки не сбрасывает согласованные стадии', () => {
  const root = tempRoot()
  begin(root)
  closeThrough(root, 'A1', 'plan')
  const before = readStateFile(root, 'A1')
  rmSync(docPath(root, 'spec'))
  const first = expectBlocked(getStatus({ root, id: 'A1' }))
  const second = expectBlocked(getStatus({ root, id: 'A1' }))
  assert.match(first.reason, /spec/)
  assert.ok(first.reason.includes(docPath(root, 'spec')))
  assert.equal(first.reason, second.reason)
  const stub = stubRunners()
  const attempts = [
    nextPackage({ root, id: 'A1', now: new Date('2026-12-16T00:00:00Z') }),
    validateDraft({ root, id: 'A1' }),
    submitDraft({ root, cwd: root, id: 'A1', runners: stub.runners, now: new Date('2026-12-16T00:00:00Z') }),
    doneStage({ root, cwd: root, id: 'A1', stage: 'implement', evidence: 'result.md' }),
  ]
  for (const result of attempts) assert.match(expectBlocked(result).reason, /spec/)
  assert.equal(stub.calls.review.length, 0)
  assert.deepEqual(readStateFile(root, 'A1'), before)
})

test('U3: прежний документ восстанавливает работу без пересогласования', () => {
  const root = tempRoot()
  begin(root)
  closeThrough(root, 'A1', 'plan')
  const before = readStateFile(root, 'A1')
  rmSync(docPath(root, 'spec'))
  expectBlocked(getStatus({ root, id: 'A1' }))
  writeFileSync(docPath(root, 'spec'), 'черновик')
  const result = expectOk(getStatus({ root, id: 'A1' }))
  assert.equal(result.current, 'implement')
  assert.deepEqual(readStateFile(root, 'A1'), before)
})

test('U2: отсутствие прав на чтение не сбрасывает согласование', () => {
  const root = tempRoot()
  begin(root)
  closeThrough(root, 'A1', 'plan')
  const before = readStateFile(root, 'A1')
  const file = docPath(root, 'spec')
  const originalRead = fs.readFileSync
  const mocked = mock.method(fs, 'readFileSync', (path, ...args) => {
    if (path === file) throw Object.assign(new Error('нет доступа'), { code: 'EACCES' })
    return originalRead(path, ...args)
  })
  try {
    const response = expectBlocked(getStatus({ root, id: 'A1' }))
    assert.match(response.reason, /доступ|прочитать/i)
    assert.deepEqual(readStateFile(root, 'A1'), before)
  } finally {
    mocked.mock.restore()
  }
})

test('U4: возвращение изменённого документа фиксирует drift', () => {
  const root = tempRoot()
  begin(root)
  closeThrough(root, 'A1', 'plan')
  rmSync(docPath(root, 'spec'))
  expectBlocked(getStatus({ root, id: 'A1' }))
  writeFileSync(docPath(root, 'spec'), 'изменённая версия')
  const result = expectOk(getStatus({ root, id: 'A1' }))
  assert.deepEqual(result.drift, [{ stage: 'spec', file: docPath(root, 'spec') }])
  assert.equal(stageOf(readStateFile(root, 'A1'), 'spec')?.status, 'done')
})

test('U21: изменённый восстановленный документ требует sync после согласования текущей стадии', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'test-plan')
  rmSync(docPath(root, 'spec'))
  expectBlocked(getStatus({ root, id: 'A1' }))
  writeFileSync(docPath(root, 'spec'), 'правка спеки')
  expectOk(getStatus({ root, id: 'A1' }))
  expectBlocked(syncDrift({ root, id: 'A1' }))
  expectOk(closeStage({ root, id: 'A1', stage: 'plan', evidence: writeDoc(root, 'plan') }))
  assert.equal(expectOk(syncDrift({ root, id: 'A1' })).drift, undefined)
})

test('U11: архивированные планы после review не мешают продолжению', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'review')
  rmSync(docPath(root, 'plan')); rmSync(docPath(root, 'test-plan'))
  assert.equal(expectOk(getStatus({ root, id: 'A1' })).current, 'pr')
})

test('U12: после review отсутствие спеки по-прежнему блокирует', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'review')
  rmSync(docPath(root, 'spec'))
  assert.match(expectBlocked(getStatus({ root, id: 'A1' })).reason, /spec/)
})

for (const [id, file] of [['U24', 'plan'], ['U25', 'test-plan']] as const) {
  test(`${id}: до review отсутствующий документ блокирует`, () => {
    const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'plan')
    const before = readStateFile(root, 'A1')
    rmSync(docPath(root, file))
    assert.match(expectBlocked(getStatus({ root, id: 'A1' })).reason, new RegExp(file))
    assert.deepEqual(readStateFile(root, 'A1'), before)
  })
}
```

В `plugins/kit/tools/flow/test/guard.test.mts` добавить:

```ts
test('U5: пропавшая спека блокирует push и PR даже после review', () => {
  const root = tempRoot()
  begin(root, 'F1')
  closeThrough(root, 'F1', 'review')
  rmSync(docPath(root, 'spec'))
  for (const event of ['push', 'pr'] as const) {
    const result = ask(root, event)
    assert.equal(result.decision, 'deny')
    assert.match(result.message ?? '', /spec/)
  }
})
```

В `rules/hooks/flow-guard.test.mjs` добавить импорты `createHash`, `readFileSync`, `rmSync`; добавить тесты U30 и U31 через общий хук, зарегистрированный Claude Code и Codex:

Общий хук вызывается обоими агентами; регистрацию каждого пути отдельно подтверждают существующие тесты `I6` и `I7` в `rules/hooks/install-flow-guard.test.mjs`. Итоговый прогон включает оба этих теста наряду с приведённым поведенческим тестом. Проверить также доставку через `plugins/kit/tools/kit/src/adapters/claude.mts` и `codex.mts`; если фактический вызов конкретного агента недоступен, сообщить это явно.

```js
for (const agent of ['Claude Code', 'Codex']) {
  test(`U30/U31: ${agent} блокирует push и PR при пропавшей спеке`, () => {
    const dir = project()
    const statePath = join(dir, 'tmp', 'flow', 'F1.json')
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    const docs = join(dir, 'docs'); mkdirSync(docs, { recursive: true })
    const spec = join(docs, 'spec.md'); const bytes = 'согласованная спека'
    writeFileSync(spec, bytes)
    for (const stage of state.stages) {
      if (stage.name === 'spec') Object.assign(stage, { status: 'done', evidence: 'docs/spec.md', hash: createHash('sha256').update(bytes).digest('hex') })
      else if (stage.name !== 'pr') stage.status = 'done'
    }
    writeFileSync(statePath, JSON.stringify(state))
    assert.equal(hook(dir, push).stdout, '')
    rmSync(spec)
    for (const command of ['git push origin task-flow-f1', 'gh pr create --title x']) {
      const output = JSON.parse(hook(dir, { ...push, tool_input: { command } }).stdout).hookSpecificOutput
      assert.equal(output.permissionDecision, 'deny')
      assert.match(output.permissionDecisionReason, /spec/)
    }
  })
}
```

В `mods/flow-guard-opencode.test.mjs` добавить импорты `createHash` и `readFileSync`, затем тест U32:

```js
test('U32: OpenCode блокирует push и PR при пропавшей спеке', async () => {
  const dir = project()
  execFileSync(process.execPath, [join(KIT, 'plugins/kit/tools/flow/cli/main.mts'), 'start', 'F1', '--no-tracker'], { cwd: dir })
  const statePath = join(dir, 'tmp', 'flow', 'F1.json')
  const state = JSON.parse(readFileSync(statePath, 'utf8'))
  mkdirSync(join(dir, 'docs'), { recursive: true })
  const spec = join(dir, 'docs', 'spec.md'); const bytes = 'согласованная спека'
  writeFileSync(spec, bytes)
  for (const stage of state.stages) {
    if (stage.name === 'spec') Object.assign(stage, { status: 'done', evidence: 'docs/spec.md', hash: createHash('sha256').update(bytes).digest('hex') })
    else if (stage.name !== 'pr') stage.status = 'done'
  }
  writeFileSync(statePath, JSON.stringify(state))
  const handlers = {}
  await register({
    location: { directory: dir },
    session: { hook: async () => {}, synthetic: async () => {}, context: async () => [] },
    tool: { hook: async (name, handler) => { handlers[name] = handler } },
  }, nodeRun(KIT, dir))
  const commands = ['git push origin task-flow-f1', 'gh pr create --base main']
  for (const command of commands) await handlers['execute.before']({ tool: 'shell', input: { command } })
  rmSync(spec)
  for (const command of commands) await assert.rejects(handlers['execute.before']({ tool: 'shell', input: { command } }), /spec/)
})
```

<!-- plan-review:end -->

<!-- plan-review:implementation -->

Добавить импорты `syncDrift`, `closeStage`, `writeDoc`, `nextPackage`, `validateDraft`, `submitDraft`, `doneStage` и `stubRunners` в `invalidation.test.mts`. Обновить старые тесты автоматического сброса U27, U28 и U30: они должны проверять блокировку до явного сброса и неизменность согласований. U20 покрыт повторной диагностикой в U1. Запустить `node --test plugins/kit/tools/flow/test/invalidation.test.mts` и убедиться, что новые проверки падают по причине старого автоматического сброса.

- [ ] **Step 2: Разделить наблюдение и изменения состояния**

Проверять документы до изменения состояния и освобождения сессии, разделяя `ENOENT` и другие ошибки чтения. `loadTask` при недоступности возвращает `blocked` с путём и стадией, не вызывает `invalidate` и не пишет состояние. Не возвращать ошибку как отсутствие задачи: `openTaskForBranch` в `guard.mts` сейчас игнорирует `blocked`, а общий `catch` разрешает действие; для найденной задачи с недоступным документом выдавать `deny` на push/PR. Наблюдение и применение переходов выполнять под общей блокировкой задачи: сейчас первый `loadTask` в `submit`, `done` и `wait` находится до неё, а `closeStage` работает без блокировки. Повторно проверить состояние внутри блокировки непосредственно перед фиксацией.

Проверять доступность прежде чем исключить по `currentStage === null` завершённую задачу: при пропавшей постоянной спеке её `push`/PR тоже должны блокироваться. Текущие отдельные правила fail-open для отсутствующего или повреждённого чужого состояния не расширять на известную задачу с недоступным документом.

Создать `plugins/kit/tools/flow/src/availability.mts`:

```ts
import fs from 'node:fs'
import { resolve } from 'node:path'
import { isToleratedMissing } from './invalidate.mts'
import type { TaskState } from './types.mts'

export interface UnavailableDocument {
  stage: string
  path: string
  kind: 'missing' | 'unreadable'
}

export function unavailableDocuments(root: string, state: TaskState): UnavailableDocument[] {
  const unavailable: UnavailableDocument[] = []
  for (const stage of state.stages) {
    if (!stage.hash || !stage.evidence) continue
    const path = resolve(root, stage.evidence)
    try {
      if (!fs.statSync(path).isFile()) throw new Error('Путь не является файлом')
      fs.readFileSync(path)
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
      if (missing && isToleratedMissing(state, stage.name)) continue
      unavailable.push({ stage: stage.name, path, kind: missing ? 'missing' : 'unreadable' })
    }
  }
  return unavailable
}
```

Для `loadTask` после `select` вызвать `unavailableDocuments`; для каждого результата строить сообщение со стадией и путём. Для `missing` объяснять возможность восстановления файла или явного подтверждённого сброса, для `unreadable` — ошибку доступа. Не считать `ENOENT` при втором чтении доказательством успешного перехода: под блокировкой повторить наблюдение перед применением, а ошибки возвращать в обычном формате `blocked`.

Добавить в тип `BlockedResponse.kind` значение `unavailable`, чтобы `guard` мог надёжно отличить известное недоступное доказательство от повреждённого или отсутствующего состояния другой задачи. Пример построения ответа в `loadTask`:

```ts
const unavailable = unavailableDocuments(root, selected.state)
if (unavailable.length) {
  const details = unavailable.map(item => `${item.stage}: ${item.path} (${item.kind === 'missing' ? 'файл отсутствует' : 'ошибка доступа'})`).join('; ')
  return { response: { result: 'blocked', kind: 'unavailable', reason: `Документы задачи ${selected.state.id} недоступны: ${details}. Восстановите файл или подтвердите сброс через flow reset-missing.` } }
}
```

В `openTaskForBranch` сохранить подходящего кандидата с `kind: 'unavailable'` наряду с открытыми задачами и применить то же правило самого длинного id; не подменять его `undefined`. Для `push`/`pr` вернуть `deny` с причиной недоступности, для `session-start` и `stop` отдать соответствующее сообщение и действовать по правилам событий. Ошибки несвязанных состояний продолжают обрабатываться существующим образом.

Для операций с записью сначала использовать `selectTask` только для выбора id, затем вызвать `withTaskLock` и внутри него заново `loadTask`; не брать тот же lock повторно. Для `wait` длительное ожидание результата выполнять вне lock, но под lock повторно читать состояние, сессию и доказательства непосредственно перед обработкой. Проверка статуса не должна незаметно вызывать сброс; если она регистрирует drift, запись выполняется под тем же lock.

### Task 2: Подтверждённый сброс и безопасное ожидание

**Files:**
- Modify: `plugins/kit/tools/flow/src/restart.mts`, `plugins/kit/tools/flow/src/wait.mts`, CLI и состояние задачи.
- Test: тесты сброса, ожидания и блокировок в `plugins/kit/tools/flow/test/`.

**Test IDs:** U6, U7, U8, U9, U10, U22, U23, U29

- [ ] **Step 1: Тесты сброса и решений**

<!-- plan-review:end -->

<!-- plan-review:tests -->

Создать `plugins/kit/tools/flow/test/reset-missing.test.mts`:

```ts
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { test } from 'node:test'
import { resetMissing } from '../src/reset-missing.mts'
import { begin, closeThrough, docPath, expectBlocked, expectOk, readStateFile, tempRoot } from './support.mts'

const now = new Date('2026-12-16T00:00:00Z')

test('U9: подтверждённое удаление сбрасывает нужные стадии', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'plan')
  const path = docPath(root, 'spec'); rmSync(path)
  expectOk(resetMissing({ root, id: 'A1', stage: 'spec', evidence: path, reason: 'документ удалён', now }))
  const state = readStateFile(root, 'A1')
  const index = state.stages.findIndex(stage => stage.name === 'spec')
  assert.ok(index >= 0 && state.stages.slice(index).every(stage => stage.status === 'pending'))
  assert.ok(state.history?.some(entry => entry.event === 'restart' && entry.stage === 'spec' && entry.reason === 'документ удалён'))
})

test('U10: другой путь не меняет согласование', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'plan')
  const before = readStateFile(root, 'A1')
  rmSync(docPath(root, 'spec'))
  expectBlocked(resetMissing({ root, id: 'A1', stage: 'spec', evidence: docPath(root, 'plan'), reason: 'ошибка', now }))
  assert.deepEqual(readStateFile(root, 'A1'), before)
})

test('U29: без причины или при вернувшемся файле сброс запрещён', () => {
  const root = tempRoot(); begin(root); closeThrough(root, 'A1', 'plan')
  const before = readStateFile(root, 'A1'); const path = docPath(root, 'spec')
  expectBlocked(resetMissing({ root, id: 'A1', stage: 'spec', evidence: path, reason: 'удалён', now }))
  assert.deepEqual(readStateFile(root, 'A1'), before)
  rmSync(path)
  expectBlocked(resetMissing({ root, id: 'A1', stage: 'spec', evidence: path, reason: '', now }))
  assert.deepEqual(readStateFile(root, 'A1'), before)
})
```

В `plugins/kit/tools/flow/test/wait.test.mts` добавить импорты `rmSync`, `readFileSync`, `closeThrough`, `docPath` и тест:

```ts
test('U6: ответ сохраняется при временно отсутствующей спеке', () => {
  const root = tempRoot(); begin(root, 'A2'); closeThrough(root, 'A2', 'spec'); seedRules(root)
  const path = join(root, 'tmp', 'drafts', 'a2-test-plan.md')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '# Тест-план\n\n## R1 · Поведение\n\n**U1 · случай** [unit]\n- Дано: вход\n- Когда: вызов\n- Тогда: ответ\n- Ловит: сбой\n')
  const stub = stubRunners({ review: [CONVERGED], result: { decision: 'approved' } })
  assert.equal(submitDraft({ root, cwd: root, id: 'A2', runners: stub.runners, now: NOW }).result, 'pending')
  const spec = docPath(root, 'spec'); const original = readFileSync(spec)
  const before = readStateFile(root, 'A2'); rmSync(spec)
  assert.equal(wait(root).result, 'blocked')
  assert.deepEqual(readStateFile(root, 'A2'), before)
  writeFileSync(spec, original)
  assert.equal(wait(root).result, 'approved')
})

test('U7: изменённый черновик не получает старый approved', () => {
  const root = submitted({ result: { decision: 'approved' } })
  const session = readStateFile(root, 'A2').session!
  writeFileSync(session.draft, `${SPEC}\nНовая версия.`)
  assert.equal(wait(root).result, 'blocked')
  assert.equal(stageOf(readStateFile(root, 'A2'), 'spec')?.status, 'pending')
})

test('U23: изменённая согласованная спека не подтверждает старый тест-план', () => {
  const root = tempRoot(); begin(root, 'A2'); closeThrough(root, 'A2', 'spec'); seedRules(root)
  const path = join(root, 'tmp', 'drafts', 'a2-test-plan.md')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '# Тест-план\n\n## R1 · Поведение\n\n**U1 · случай** [unit]\n- Дано: вход\n- Когда: вызов\n- Тогда: ответ\n- Ловит: сбой\n')
  const stub = stubRunners({ review: [CONVERGED], result: { decision: 'approved' } })
  assert.equal(submitDraft({ root, cwd: root, id: 'A2', runners: stub.runners, now: NOW }).result, 'pending')
  writeFileSync(docPath(root, 'spec'), 'изменённое основание')
  assert.equal(wait(root).result, 'blocked')
  assert.equal(stageOf(readStateFile(root, 'A2'), 'test-plan')?.status, 'pending')
})

test('U22: решение другой стадии и другой задачи не применяется', () => {
  const root = submitted({ result: { decision: 'approved' } })
  const statePath = join(root, 'tmp', 'flow', 'A2.json')
  const state = readStateFile(root, 'A2')
  state.session!.stage = 'plan'
  writeFileSync(statePath, JSON.stringify(state))
  const before = readStateFile(root, 'A2')
  assert.equal(wait(root).result, 'blocked')
  assert.deepEqual(readStateFile(root, 'A2'), before)
  assert.equal(waitForDecision({ root, id: 'B2', timeoutMs: 0 }).result, 'blocked')
  assert.deepEqual(readStateFile(root, 'A2'), before)
})

test('U8: старое решение не применяется после смены поколения сессии', () => {
  const root = submitted({})
  let replacement
  const response = waitForDecision({ root, id: 'A2', timeoutMs: 1000, sleep: () => {
    const state = readStateFile(root, 'A2')
    const session = state.session!
    writeFileSync(session.resultFile, JSON.stringify({ decision: 'approved' }))
    session.sessionId = 'другая-сессия'
    writeFileSync(join(root, 'tmp', 'flow', 'A2.json'), JSON.stringify(state))
    replacement = state
  } })
  assert.equal(response.result, 'blocked')
  assert.deepEqual(readStateFile(root, 'A2'), replacement)
})

test('U8: поздний ответ старой сессии не попадает в новую', () => {
  const root = submitted({})
  const statePath = join(root, 'tmp', 'flow', 'A2.json')
  const state = readStateFile(root, 'A2')
  const oldResult = state.session!.resultFile
  state.session!.resultFile = `${oldResult}.new-generation`
  state.session!.sessionId = 'новое-поколение'
  writeFileSync(statePath, JSON.stringify(state))
  writeFileSync(oldResult, JSON.stringify({ decision: 'approved' }))
  assert.equal(wait(root).result, 'pending')
  assert.equal(stageOf(readStateFile(root, 'A2'), 'spec')?.status, 'pending')
})
```

<!-- plan-review:end -->

<!-- plan-review:implementation -->

Выполнить scoped tests и убедиться, что они падают из-за отсутствующей команды и защиты при недоступности. U8 использует встроенный `sleep` как барьер: сессия заменяется после начала ожидания и до чтения решения под lock, причём путь результата остаётся прежним.

- [ ] **Step 2: Реализовать явный сброс и повторную проверку сессии**

Ввести `flow reset-missing <стадия> --evidence <путь> --reason <причина> [--task <id>]`; добавить команду в `plugins/kit/tools/flow/cli/run.mts`, позиционный разбор и help, используя существующие флаги `--evidence`, `--reason`, `--task`. Операция должна загрузить задачу без автоматического изменения, взять её lock, перечитать состояние и под lock повторно проверить: стадия является документной, путь совпадает с зарегистрированным `evidence`, причина непуста, файл действительно отсутствует (`ENOENT`; любая другая ошибка — отказ). Только после этого сбросить указанную и следующие стадии, закрыть связанную сессию и записать причину в историю. Если файл появился между проверками — вернуть отказ. Обновить `rules/skills/executing-plans.md` и `plugins/kit/skills/task-flow/SKILL.md`, описав различие технического восстановления, подтверждённого сброса и `restart` из-за другой задачи.

В `task-access.mts` выделить `selectTask` из существующей `select`: она только выбирает и читает состояние, не вызывает `invalidate` и сохраняет существующую обработку испорченного состояния. `resetMissing` использует `selectTask` до и после `withTaskLock`; обычные команды продолжают через `loadTask`. В `invalidate.mts` выделить существующий блок сброса в `resetFromStage(root, state, index)`: он сначала вычисляет все хеши, необходимые для `superseded`, не меняя состояние и не освобождая копию; только после успешного чтения всех доступных документов возвращает результат применения сброса. Для целевого отсутствующего файла допускается только `ENOENT`. Освобождение копии показа производить после успешной записи состояния; ошибки не должны частично уничтожать документы.

Тело операции после получения блокировки должно соответствовать этому контракту:

```ts
const loaded = selectTask({ root, id: task })
if (!('state' in loaded)) return loaded.response
const state = loaded.state
const index = state.stages.findIndex(item => item.name === stage)
if (index < 0 || !isDocumentStage(state.stages[index].name)) return blocked('Нужна документная стадия.')
const target = state.stages[index]
if (!reason?.trim() || !target.evidence || !target.hash) return blocked('Нужны согласованный документ и причина сброса.')
const requested = repoRelative(root, root, evidence ?? '')
const registered = repoRelative(root, root, target.evidence)
if (requested === null || registered === null || requested !== registered) return blocked('Путь не совпадает с доказательством стадии.')
try {
  statSync(resolve(root, registered))
  return blocked('Документ доступен; сброс отменён.')
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return blocked('Не удалось проверить документ; сброс отменён.')
}
const previousSession = state.session
const prepared = resetFromStage(root, state, index)
if ('result' in prepared) return prepared
mark(state, 'restart', target.name, now, reason.trim())
writeState(root, state)
if (previousSession && previousSession !== state.session) releaseSessionView(root, previousSession)
return ok(state)
```

Значение `task` получают из первого вызова `selectTask`; относительный путь сверяют нормализованно, включая защиту от символьных ссылок. Состояние `state` — свежая копия, любые ошибки подготовки возвращаются до `writeState`. Перенос логики `superseded`, `drift`, `annotated`, `method`, `reviews` и `afterReset` должен сохранять прежние результаты успешного сброса.

Для `wait` повторно читать сессию и все доказательства под той же блокировкой непосредственно перед применением результата: проверить идентификатор задачи, текущую стадию, `resultFile`, хеши черновика и показанной копии. При временной недоступности вернуть `blocked`, не удалять файл результата и не менять состояние сессии. При изменении версии вернуть устаревшее решение и потребовать новый показ. Проверки и применение результата должны быть неделимы по отношению к `reset-missing` и смене сессии.

Добавить каждой новой сессии неизменяемый `sessionId: randomUUID()`; `wait` запоминает его до ожидания и сверяет под lock после получения результата наряду с задачей, стадией и хешами. Старые незавершённые сессии без id мигрировать под lock до ожидания, сохраняя `resultFile` и все доказательства; конкурирующий вызов должен увидеть тот же присвоенный id. Повторное использование `resultFile` другой сессией не позволяет применить старое решение.

Каждая новая сессия получает новый уникальный путь `resultFile` с UUID, который не переиспользуется даже после закрытия или прерывания предыдущей; старый процесс Plannotator может записать только в свой путь. Путь сохраняется неизменным на всём протяжении сессии. Кроме проверки id при `wait`, проверять, что путь результата относится именно к этому поколению; существующая сессия старого формата сохраняет свой исходный путь при миграции.

### Task 3: Проверять разметку до ревью

**Files:**
- Modify: `plugins/kit/tools/flow/src/validate.mts`.
- Test: `plugins/kit/tools/flow/test/validate.test.mts` и `plugins/kit/tools/flow/test/submit.test.mts`.

**Test IDs:** U13, U14, U26, U27

- [ ] **Step 1: Тесты проверки разметки**

<!-- plan-review:end -->

<!-- plan-review:tests -->

Добавить в `plugins/kit/tools/flow/test/validate.test.mts`:

```ts
test('U13: недопустимая разметка плана отклоняется', () => {
  const body = `${PLAN_HEADER}\n${PLAN_TASK('текст')}`
  const cases = [
    [`<!-- plan-review:implementation -->\n${body}\n<!-- plan-review:tests -->\n<!-- plan-review:end -->`, /вложенн/i],
    [`вне блока\n<!-- plan-review:implementation -->\n${body}\n<!-- plan-review:end -->`, /вне/i],
    [`<!-- plan-review:implementation -->\n${body}`, /не закрыт/i],
    [`<!-- plan-review:tests -->\n${body}\n<!-- plan-review:end -->`, /implementation/i],
  ] as const
  for (const [markup, expected] of cases) {
    const root = tempRoot(); begin(root, 'A2'); closeThrough(root, 'A2', 'spec')
    expectOk(skipStage({ root, id: 'A2', stage: 'test-plan', reason: 'нет тест-плана' }))
    writeDraft(root, 'a2-plan.md', markup)
    assert.match(expectBlocked(validateDraft({ root })).reason, expected)
  }
})
test('U14: план без разметки допустим', () => {
  const root = tempRoot(); begin(root, 'A2'); closeThrough(root, 'A2', 'spec')
  expectOk(skipStage({ root, id: 'A2', stage: 'test-plan', reason: 'нет тест-плана' }))
  writeDraft(root, 'a2-plan.md', `${PLAN_HEADER}\n${PLAN_TASK('текст')}`)
  expectOk(validateDraft({ root }))
})
test('U14: корректно размеченный план допустим', () => {
  const root = tempRoot(); begin(root, 'A2'); closeThrough(root, 'A2', 'spec')
  expectOk(skipStage({ root, id: 'A2', stage: 'test-plan', reason: 'нет тест-плана' }))
  writeDraft(root, 'a2-plan.md', `<!-- plan-review:implementation -->\n${PLAN_HEADER}\n${PLAN_TASK('текст')}\n<!-- plan-review:end -->\n<!-- plan-review:tests -->\nтесты\n<!-- plan-review:end -->\n`)
  expectOk(validateDraft({ root }))
})
test('U26: validate не создаёт копию показа', () => {
  const root = tempRoot(); begin(root, 'A2'); closeThrough(root, 'A2', 'spec')
  expectOk(skipStage({ root, id: 'A2', stage: 'test-plan', reason: 'нет тест-плана' }))
  const draft = writeDraft(root, 'a2-plan.md', `${PLAN_HEADER}\n${PLAN_TASK('текст')}`)
  const before = readdirSync(dirname(draft)).sort()
  expectOk(validateDraft({ root }))
  assert.deepEqual(readdirSync(dirname(draft)).sort(), before)
})
test('U13: submit не запускает ревью для непоказываемой разметки', () => {
  const root = tempRoot(); begin(root, 'A2'); closeThrough(root, 'A2', 'spec')
  expectOk(skipStage({ root, id: 'A2', stage: 'test-plan', reason: 'нет тест-плана' }))
  seedRules(root)
  writeDraft(root, 'a2-plan.md', `${PLAN_HEADER}\n${PLAN_TASK('текст')}\n<!-- plan-review:implementation -->\nне закрыт`)
  const stub = stubRunners()
  const response = submitDraft({ root, cwd: root, id: 'A2', runners: stub.runners, now: new Date('2026-12-16T00:00:00Z') })
  assert.equal(response.result, 'blocked')
  assert.equal(stub.calls.review.length, 0)
})
test('U27: маркеры плана в диагнозе не проверяются как разметка плана', () => {
  const root = tempRoot()
  expectOk(startTask({ root, id: 'B1', noTracker: true, type: 'bug' }))
  const diagnosis = ['# Диагноз', '<!-- plan-review:implementation -->', '## Симптом', 'Ошибка видна.', '## Причина', 'Причина найдена.', '## Воспроизведение', 'Повторить сценарий.', '## Не проверено', 'Другое окружение.', '## Регрессионный тест', 'Проверить ошибку.', '## Решение', 'fix'].join('\n\n')
  writeDraft(root, 'b1-diagnosis.md', diagnosis)
  expectOk(validateDraft({ root }))
})
```

<!-- plan-review:end -->

<!-- plan-review:implementation -->

Добавить `readdirSync` к импорту из `node:fs`, `startTask` к импорту из `flow.mts`, импорты `submitDraft`, `seedRules`, `stubRunners` из соответствующих файлов. Сначала выполнить scoped test и убедиться, что он падает на прежнем поведении.

- [ ] **Step 2: Использовать существующий разбор выборки в validate**

В `validate.mts` импортировать `selectPlanBlocks` и `IMPLEMENTATION_LABEL` из `plan-review.mts`. При стадии `plan` вызвать `selectPlanBlocks` на прочитанном тексте и добавить сообщение об ошибке к остальным проблемам без записи копии файла. Запустить scoped tests до успеха.

Заменить существующий вызов `validateDocument` и проверку ошибок на:

```ts
const markdown = readFileSync(path, 'utf8')
const { problems, taskCount } = validateDocument(stage, markdown, { testPlan, testPlanText })
if (stage === 'plan') {
  try {
    selectPlanBlocks(markdown, [IMPLEMENTATION_LABEL])
  } catch (error) {
    problems.push(`Ошибка разметки плана: ${error instanceof Error ? error.message : String(error)}.`)
  }
}
if (problems.length > 0) return blocked(`Документ ${path} не прошёл проверку: ${problems.join(' ')}`)
```

### Task 4: Восстановить показ после исчерпания ревью

**Files:**
- Modify: `plugins/kit/tools/flow/src/review.mts`, `plugins/kit/tools/flow/src/plan-review.mts`, `plugins/kit/tools/flow/src/submit.mts`, `plugins/kit/tools/flow/src/wait.mts`, `plugins/kit/skills/task-flow/SKILL.md`.
- Test: `plugins/kit/tools/flow/test/review-loop.test.mts`, тесты выбора плана и фикстура текущего состояния C1.

**Test IDs:** U15, U16, U17, U18, U19, U28

- [ ] **Step 1: Тесты восстановления плана и повторного согласования**

<!-- plan-review:end -->

<!-- plan-review:tests -->

В `plugins/kit/tools/flow/test/plan-review.test.mts` импортировать `sameReviewedContent`, `renderFullPlanReview` и добавить:

```ts
test('U16: изменения содержания нельзя выдать за исправление маркеров', () => {
  const original = implementation('Первая строка\n```ts\nconst value = 1\n```\nПоследняя строка')
  const changedMarkup = tagged('tests', 'Первая строка\n```ts\nconst value = 1\n```\nПоследняя строка')
  assert.equal(sameReviewedContent(original, changedMarkup), true)
  for (const changed of [
    changedMarkup.replace('Первая', 'Другая'),
    changedMarkup.replace('value = 1', 'value = 2'),
    changedMarkup.replace('Последняя строка', 'Последняя  строка'),
    tagged('tests', 'Последняя строка\n```ts\nconst value = 1\n```\nПервая строка'),
  ]) assert.equal(sameReviewedContent(original, changed), false)
})

test('U15: полный показ содержит выбранные и исключённые части', () => {
  const plan = implementation('Видимое решение') + tagged('tests', 'Ранее скрытый тест')
  const shown = renderFullPlanReview(plan)
  assert.match(shown, /Видимое решение/)
  assert.match(shown, /Ранее скрытый тест/)
  assert.match(shown, /implementation/)
  assert.match(shown, /tests/)
})

test('U18: совпадение не подтверждается без проверенной версии', () => {
  assert.equal(sameReviewedContent('', implementation('Изменённый план')), false)
})

test('U17: новая выборка не закрывается автоматически при skipPlannotator', () => {
  const { root, draft, content, submit } = planDraft()
  const atCap = stubRunners({ review: [{ ...REVIEW, iter: 3, atCap: true, converged: false, verdict: 'ISSUES_REMAIN' }] })
  assert.equal(submit(atCap.runners).result, 'review-feedback')
  const note = '## Не сошлись\n\nЗамечание ревью.\n<!-- plan-review-disagreement:end -->\n'
  const changed = content.replace('# План реализации', `${note}# План реализации`).replace('<!-- plan-review:tests -->', '<!-- plan-review:implementation -->')
  assert.doesNotThrow(() => selectPlanBlocks(changed, ['implementation']))
  writeFileSync(draft, changed)
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, '.claude', 'dev-conventions.json'), JSON.stringify({ documents: { skipPlannotator: { plan: true } } }))
  const next = stubRunners()
  assert.equal(submit(next.runners).result, 'pending')
  assert.equal(next.calls.review.length, 0)
  assert.match(readFileSync(next.calls.plannotator[0].draft, 'utf8'), /testFixture/)
})

test('U19: старый план C1 повторно показывается без нового ревью', () => {
  const { root, draft, content, submit } = planDraft()
  const reviewed = content.replace(/^<!-- plan-review:implementation -->\n/, '').replace('### Task 1:', '<!-- plan-review:implementation -->\n### Task 1:')
  const block = '<!-- plan-review:disagreement -->\n## Не сошлись\n\nЗамечание.\n<!-- plan-review-disagreement:end -->\n'
  writeFileSync(draft, block + reviewed)
  const state = readState(root, 'A1')!
  state.reviews = { plan: { status: 'exhausted', draft, draftHash: createHash('sha256').update(reviewed).digest('hex') } }
  writeState(root, state)
  expectOk(recoverPlan({ root, id: 'A1' }))
  const note = '## Не сошлись\n\nЗамечание.\n<!-- plan-review-disagreement:end -->\n'
  writeFileSync(draft, content.replace('# План реализации', `${note}# План реализации`))
  const next = stubRunners()
  assert.equal(submit(next.runners).result, 'pending')
  assert.equal(next.calls.review.length, 0)
  assert.match(readFileSync(next.calls.plannotator[0].draft, 'utf8'), /testFixture/)
  assert.equal(readState(root, 'A1')?.reviews?.plan?.status, 'exhausted')
})
```

Создать `plugins/kit/tools/flow/test/recover-plan.test.mts`:

```ts
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { recoverPlan } from '../src/recover-plan.mts'
import { readState, writeState } from '../src/store.mts'
import { begin, closeThrough, expectBlocked, expectOk, tempRoot } from './support.mts'

const note = '<!-- plan-review:disagreement -->\n## Не сошлись\n\nЗамечание ревью.\n<!-- plan-review-disagreement:end -->\n'

test('U19: старый план восстанавливается по хешу без перезапуска', () => {
  const root = tempRoot(); begin(root, 'C1'); closeThrough(root, 'C1', 'test-plan')
  const draft = join(root, 'tmp', 'drafts', 'c1-plan.md')
  mkdirSync(dirname(draft), { recursive: true })
  const reviewed = '# План\n\n<!-- plan-review:implementation -->\nСодержание\n<!-- plan-review:end -->\n'
  writeFileSync(draft, note + reviewed)
  const state = readState(root, 'C1')!
  state.reviews = { plan: { status: 'exhausted', draft, draftHash: createHash('sha256').update(reviewed).digest('hex') } }
  writeState(root, state)
  const before = readState(root, 'C1')
  expectOk(recoverPlan({ root, id: 'C1' }))
  assert.equal(readFileSync(join(root, 'tmp', 'flow', 'C1', `reviewed-plan-${state.reviews!.plan!.draftHash}.md`), 'utf8'), reviewed)
  assert.equal(readFileSync(draft, 'utf8'), note + reviewed)
  assert.deepEqual(readState(root, 'C1'), before)
})

test('U18: восстановление отказывает при несовпадении хеша', () => {
  const root = tempRoot(); begin(root, 'C1'); closeThrough(root, 'C1', 'test-plan')
  const draft = join(root, 'tmp', 'drafts', 'c1-plan.md')
  mkdirSync(dirname(draft), { recursive: true }); writeFileSync(draft, note + 'изменённый план')
  const state = readState(root, 'C1')!
  state.reviews = { plan: { status: 'exhausted', draft, draftHash: 'не тот хеш' } }
  writeState(root, state)
  const before = readState(root, 'C1')
  expectBlocked(recoverPlan({ root, id: 'C1' }))
  assert.deepEqual(readState(root, 'C1'), before)
  assert.equal(readFileSync(draft, 'utf8'), note + 'изменённый план')
})
```

<!-- plan-review:end -->

<!-- plan-review:implementation -->

Добавить импорты `createHash`, `recoverPlan`, `readState` и `writeState` в `plan-review.test.mts`. U28 проверяется существующим тестом `U6` в `plan-review.test.mts`: он меняет полную версию после показа и требует `blocked`. Выполнить scoped tests и убедиться, что они падают из-за отсутствующих проверки и показа.

Синтетическая фикстура U19 повторяет форму разметки C1, но не её личные байты. Дополнительно до восстановления настоящей задачи выполнить локальную проверку её черновика: удалить только разрешённый блок «Не сошлись» в памяти и сверить SHA-256 остатка с `reviews.plan.draftHash` из `tmp/flow/C1.json`; если не совпадает, остановиться без модификации C1. После реализации отдельно проверить `recover-plan --task C1`, целостность состояния и показ полного плана без `restart` на реальной задаче. Не включать файл C1 в общие фикстуры.

- [ ] **Step 2: Реализовать проверку версии и показ полного плана**

На завершении каждой итерации сохранять неизменяемый снимок `tmp/flow/<id>/reviewed-plan-<sha256>.md`. Сначала атомарно создать файл, затем сохранить его путь и SHA-256 в состоянии ревью; при чтении вновь сверять хеш. Если процесс остановился между записью файла и состояния, неиспользуемый снимок безопасен и может быть использован повторно после проверки хеша. Разные редакции получают разные пути. Для старого состояния, включая C1, сначала попытаться восстановить исходный текст удалением только корректного блока «Не сошлись» и сверить полный SHA-256 с `draftHash`; при несовпадении вернуть отказ без изменений.

В `plan-review.mts` реализовать сравнение точных байтов содержательных строк, убирая только отдельные корректные строки `<!-- plan-review:implementation -->`, `<!-- plan-review:tests -->`, `<!-- plan-review:end -->` вне кодовых блоков и допустимый блок разногласий; перевод строки, пробелы, код и порядок остальных строк не нормализовать. Нельзя принимать невалидную исходную версию без проверки хеша. Валидность исправленной разметки проверять `selectPlanBlocks` до показа. Сравнение не должно интерпретировать похожие строки внутри ограждённых блоков кода как маркеры.

Вынести разбор строк маркеров и ограждённых блоков, уже используемый `selectPlanBlocks`, в общий внутренний проход, возвращающий как выбранные блоки, так и исходные строки без распознанных маркеров. Публичный интерфейс сравнения:

```ts
export function sameReviewedContent(reviewed: string, candidate: string): boolean {
  return contentWithoutReviewMarkup(reviewed) === contentWithoutReviewMarkup(candidate)
}
```

`contentWithoutReviewMarkup` обязан обрабатывать те же отступы списков, вид и длину ограды, CRLF и отсутствие завершающего перевода строки, что `selectPlanBlocks`. Обычные HTML-комментарии не удалять. Блок «Не сошлись» снимать только из той позиции и по тому шаблону, которые уже проверяет `review.mts`; не исключать похожий текст в других частях плана.

Лексическое распознавание маркеров и проверку их парности разделить: проверенная старая версия C1 содержит неверную структуру и должна допускаться к сравнению после проверки хеша, но новая версия проходит полную валидацию до показа. Сравнение не предполагает, что исходный текст уже разбирается как корректный план.

Для старого состояния без сохранённого снимка добавить `flow recover-plan --task <id>`: под блокировкой прочитать текущий черновик, удалить только разрешённый блок «Не сошлись», проверить SHA-256 оставшегося текста против `draftHash` исчерпанного ревью и сохранить подтверждённый снимок, не меняя черновик или историю. При несовпадении отказать без записи. После этого автор исправляет маркеры в том же черновике; `flow submit` сравнивает его с этим снимком и показывает полный план. Повторный запуск `recover-plan` с тем же снимком идемпотентен.

Экспортировать из `review.mts` чистую функцию `reviewedTextWithoutDisagreement(markdown: string): string | undefined`, которая использует те же `UNMARKED_DISAGREEMENT` и `PLAN_DISAGREEMENT`, что проверка исчерпанного ревью. Добавить `recover-plan` в `plugins/kit/tools/flow/cli/run.mts` как команду без позиционных аргументов с `--task`. Для пути снимка использовать `tmp/flow/<id>/reviewed-plan-<sha256>.md`, создавать родительскую папку и записывать файл атомарно. Перед сравнением убедиться, что проверенный путь не псевдоним черновика или цели и остаётся внутри корня репозитория через `repoRelative` и `pathsAlias`. При существующем снимке другого содержимого отказать, не перезаписывая его.

Функция `reviewedTextWithoutDisagreement` возвращает исходный текст без изменений, если блок отсутствует; если блок есть, но не распознан или не находится на допустимом месте, возвращает `undefined`. Для подтверждения пригоден только текст с сохранённым `draftHash`. Сохранение снимка и проверку изначального состояния выполнять под lock. В `recover-plan.mts` использовать порядок операций:

```ts
const loaded = loadTask({ root, id })
if (!('state' in loaded)) return loaded.response
const task = loaded.state.id
return withTaskLock(root, task, () => {
  const fresh = loadTask({ root, id: task })
  if (!('state' in fresh)) return fresh.response
  const state = fresh.state
  const progress = state.reviews?.plan
  if (currentStage(state) !== 'plan' || progress?.status !== 'exhausted' || !progress.draftHash) {
    return blocked('Нет исчерпанного ревью текущего плана для восстановления.')
  }
  if (!/^[a-f0-9]{64}$/.test(progress.draftHash)) return blocked('Недопустимый хеш проверенного плана.')
  const draft = resolve(root, progress.draft)
  const snapshot = join(root, 'tmp', 'flow', task, `reviewed-plan-${progress.draftHash}.md`)
  if (repoRelative(root, root, draft) === null || repoRelative(root, root, snapshot) === null || pathsAlias(draft, snapshot)) {
    return blocked('Недопустимый путь черновика или снимка.')
  }
  let text: string
  try { text = readFileSync(draft, 'utf8') } catch { return blocked(`Не удалось прочитать черновик ${draft}.`) }
  const reviewed = reviewedTextWithoutDisagreement(text)
  if (reviewed === undefined || createHash('sha256').update(reviewed).digest('hex') !== progress.draftHash) {
    return blocked('Проверенная версия плана недоступна или её хеш не совпадает.')
  }
  mkdirSync(dirname(snapshot), { recursive: true })
  const temporary = `${snapshot}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, reviewed, { flag: 'wx' })
    linkSync(temporary, snapshot)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || readFileSync(snapshot, 'utf8') !== reviewed) {
      return blocked(`Не удалось сохранить подтверждённый снимок ${snapshot}.`)
    }
  } finally {
    rmSync(temporary, { force: true })
  }
  return ok(state)
})
```

Ссылка на полностью записанный временный файл не заменяет чужой файл; перед повторным использованием сверять существующий снимок с проверенным содержимым. Проверить допустимость пути цели, если она уже определена, и исключить её совпадение со снимком.

При допустимом исправлении зафиксировать, что прежнее ревью применимо к содержанию, но не закрывать стадию автоматически: создать копию, содержащую полный текст плана с обозначенными границами выбранных и исключённых областей, и привязать к ней SHA-256 полного черновика. Независимо от `skipPlannotator` открыть явное согласование. `wait` повторно проверяет хеши полной версии и копии прежде чем принять `approved`. Если проверенная версия отсутствует или содержательные байты различаются, вернуть `blocked` без удаления черновика и истории.

- [ ] **Step 3: Проверить доставку трём агентам и выполнить итоговый прогон**

Проверить маршруты установки `flow-guard` для Claude Code, Codex и OpenCode, а также обновлённые инструкции каждого агента. Один итоговый прогон тестов после scoped TDD:

Run: `node --test 'plugins/kit/tools/flow/test/*.test.mts' 'rules/hooks/*.test.mjs' 'mods/*.test.mjs'`

Ожидается успех. `CLAUDE.md` не предусматривает отдельные сборку, type-check и lint; запускать их только если по ходу изменения появились соответствующие команды. Выполнить локальную проверку фактической версии C1 по SHA-256, затем восстановление и повторный показ полного плана. О недоступной проверке конкретного агента сообщить пользователю.

<!-- plan-review:end -->
