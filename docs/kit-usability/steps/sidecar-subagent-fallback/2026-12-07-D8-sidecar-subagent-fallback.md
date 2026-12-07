<!-- plan-review:implementation -->
## Не сошлись

Разногласий по существу нет: все три замечания третьей итерации ревью приняты, но лимит итераций не позволил проверить исправления. Правки ниже **обязательны при реализации** и имеют приоритет над шагами плана.

**1. (high) Сохранённый профиль `subagent` конфликтует с `review.agent` и `--backend`** — Task 1, Step 2. Субагент по имени профиля разрешается до сборки параметров CLI. Вместо описанных в Step 2 переменных `flagProfile`, `ignoreRoleAgent`, `backendFlag` и прежнего объявления `name`:

```ts
  const flagProfile = str(flags.profile)
  const flagBackend = str(flags.backend)
  if (flagBackend === SUBAGENT) fail(`--backend принимает ${BACKEND_IDS.join('|')}; субагент выбирается --profile=${SUBAGENT}`)
  // Профиль subagent из флага или конфига роли выше review.agent; общий sidecar.profile — ниже.
  const requested = flagProfile ?? str(roleCfg.profile) ?? (str(roleCfg.agent) ? null : str(side.profile))
  if (flagBackend === null && requested === SUBAGENT) {
    if (role !== 'review') fail(`агент «${SUBAGENT}» поддержан только для review`)
    return subagentResolution()
  }
  const configured = flagProfile ?? str(roleCfg.profile) ?? str(side.profile)
  const name = configured === SUBAGENT ? null : configured // CLI выбран флагом или агентом роли
  const roleAgent = flagProfile && str(roleCfg.agent) === SUBAGENT ? null : str(roleCfg.agent)
  const backendFlag = flagBackend ?? roleAgent
```

В тест U1 добавить сохранённый профиль поверх агента роли:

```ts
  assert.equal(resolved(review('{"sidecar":{"review":{"profile":"subagent","agent":"codex"}}}')).agent, 'subagent')
```

**2. (medium) Тест-план может измениться между принятием отчёта и показом** — Task 2, `submit.mts` (добавить в список изменяемых файлов). Перед блоком `if (stage === 'test-plan' || stage === 'plan')` запомнить `const testPlanHash = stage === 'test-plan' ? fileHash(root, draftFile) : null`, а сразу после этого блока:

```ts
  if (review && testPlanHash !== null && fileHash(root, draftFile) !== testPlanHash) {
    delete state.reviews?.[stage]
    writeState(root, state)
    return blocked('Черновик изменён во время автоматического ревью. Повторите flow submit.')
  }
```

Нового теста нет: согласованный тест-план этого кейса не содержит.

**3. (medium) U5 шире согласованного кейса** — из теста U5 убрать строку с `{ backend: 'subagent' }`. Сам запрет флага в коде остаётся.

<!-- plan-review-disagreement:end -->

# Fallback ревью на субагента хоста — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** без установленных sidecar CLI ревью документов выполняет субагент хоста, вручную и через `flow submit`.

**Architecture:** `subagent` — не CLI-адаптер, а отдельная ветка петли review: `review next` выдаёт задание (путь к промпту и путь для отчёта), а повторный вызов принимает записанный отчёт и разбирает его тем же кодом, что и отчёт CLI. Путь для отчёта свой у каждой выдачи, поэтому опоздавший ответ прошлого субагента не засчитывается. `flow` передаёт задание агенту результатом `review-handoff`.

**Tech Stack:** Node 24, `.mts` без сборки и зависимостей, `node --test`.

## Global Constraints

- `rules/base/minimal-change.md`: никаких опций и абстракций сверх спеки.
- Охват только роль `review`. Поведение `implement` и трёх CLI-адаптеров не меняется.
- Тексты существующих промптов в `review/prompts.mts` не редактируются, только добавляется новая функция.
- Типы в репозитории не проверяются компилятором: Node только срезает аннотации.
- Тела скиллов остаются нейтральными к конкретным агентам.
- В цикле TDD запускается только текущий тестовый файл; полные наборы — один раз в итоговой проверке.
- Спека: `docs/kit-usability/steps/sidecar-subagent-fallback/2026-12-07-sidecar-subagent-fallback-design.md`.

## Карта файлов

Пути относительно `plugins/kit/tools/`, кроме последних четырёх строк.

| Файл | Что меняется |
|---|---|
| `sidecar/src/profiles.mts` | выбор `subagent`: явный и автоматический |
| `sidecar/src/review/handoff.mts` (новый) | задание, приём отчёта, повторы |
| `sidecar/src/review/prompts.mts` | самодостаточный промпт для субагента |
| `sidecar/src/review/loop.mts` | ветка `subagent` в `cmdNext` |
| `sidecar/src/review/cli.mts` | `--background` для субагента выполняется синхронно |
| `sidecar/src/implement/loop.mts` | приведение типа агента |
| `flow/src/{runners,review,types,format}.mts` | результат `review-handoff` |
| `flow/src/wait.mts` | подсказка после замечаний учитывает `review-handoff` |
| `plugins/kit/skills/doc-review/SKILL.md` | инструкции хосту |
| `plugins/kit/skills/task-flow/SKILL.md` | инструкции хосту |
| `rules/skills/writing-test-plans.md` | убрать запрет fallback на субагента |
| `docs/kit-usability/2026-12-03-kit-usability-roadmap.md` | сузить описание D8 до review |

### Task 1: Субагент в sidecar: выбор профиля и петля review

Выбор профиля и его обработка в петле идут одной задачей: по отдельности `review next` остаётся сломанным.

**Test IDs:** U1, U2, U3, U4, U5, U6, U7, U8, U9, U10, U11, U12, U13, U14, U15, U16, U17

**Files:**
- Create: `plugins/kit/tools/sidecar/src/review/handoff.mts`
- Modify: `plugins/kit/tools/sidecar/src/profiles.mts`, `review/prompts.mts`, `review/loop.mts`, `review/cli.mts`, `implement/loop.mts`
- Test: `plugins/kit/tools/sidecar/test/profiles.test.mts`, `test/handoff.test.mts` (новый), `test/review.test.mts`

**Interfaces:**
- Produces: `export const SUBAGENT = 'subagent'`; для роли `review` `resolveProfile` может вернуть `profile.agent === 'subagent'`, для `implement` — только `BackendId`.
- Produces: `review next` печатает `{handoff: true, agent: 'subagent', iter, max, prompt_path, report_path, state_dir}`; пути относительны cwd. После записи отчёта — обычный результат итерации.

<!-- plan-review:end -->

<!-- plan-review:tests -->

- [ ] **Step 1: Тесты выбора профиля (U1–U7)**

Слой unit. Дописать в конец `profiles.test.mts` (там уже есть `setup`, `resolved`, а все `SIDECAR_BIN_*` указывают на `process.execPath`). Импорты: добавить `import { spawnSync } from 'node:child_process'`, `import { fileURLToPath } from 'node:url'`, а в импорт из `node:fs` — `existsSync`.

```ts
const MISSING = '/nonexistent/sidecar-bin'
const CODEX_MISSING = { message: /codex.*недоступен/, hint: /@openai\/codex/ }

// Подменяет наличие CLI на время одного вызова; installed — какие оставить установленными.
function withBins<T>(installed: string[], run: () => T): T {
  const keys = ['CODEX', 'CLAUDE', 'OPENCODE']
  const saved = keys.map((key) => process.env[`SIDECAR_BIN_${key}`])
  for (const key of keys) process.env[`SIDECAR_BIN_${key}`] = installed.includes(key.toLowerCase()) ? process.execPath : MISSING
  try {
    return run()
  } finally {
    keys.forEach((key, index) => { process.env[`SIDECAR_BIN_${key}`] = saved[index] })
  }
}

const review = (project: string, flags: Record<string, string | boolean> = {}) =>
  resolveProfile({ cwd: setup(project), role: 'review', flags })

test('U1: субагент выбирается конфигом и флагом при установленных CLI', () => {
  assert.equal(resolved(review('{"sidecar":{"profile":"codex","review":{"agent":"subagent"}}}')).agent, 'subagent')
  assert.equal(resolved(review('{"sidecar":{"review":{"profile":"subagent"}}}')).agent, 'subagent')
  assert.equal(resolved(review('{"sidecar":{"profile":"codex"}}', { profile: 'subagent' })).agent, 'subagent')
  assert.equal(resolved(review('{"sidecar":{"review":{"agent":"subagent"}}}')).agent, 'subagent')
  assert.equal(resolved(review('{"sidecar":{"review":{"agent":"codex"}}}', { profile: 'subagent' })).agent, 'subagent')
})

test('U2: настроенный codex без единого CLI заменяется субагентом', () => {
  assert.equal(withBins([], () => resolved(review('{"sidecar":{"profile":"codex"}}'))).agent, 'subagent')
})

test('U3: без настройки и без CLI субагент вместо needs_choice', () => {
  assert.equal(withBins([], () => resolved(review(''))).agent, 'subagent')
})

test('U4: при другом установленном CLI отсутствующий codex — ошибка с подсказкой', () => {
  withBins(['claude'], () => assert.throws(() => review('{"sidecar":{"profile":"codex"}}'), CODEX_MISSING))
})

test('U5: CLI из флага не подменяется субагентом', () => {
  withBins([], () => {
    assert.throws(() => review('', { profile: 'codex' }), CODEX_MISSING)
    assert.throws(() => review('', { backend: 'codex' }), CODEX_MISSING)
    assert.throws(() => review('{"sidecar":{"review":{"agent":"subagent"}}}', { profile: 'codex' }), CODEX_MISSING)
    assert.throws(() => review('', { backend: 'subagent' }), /--profile=subagent/)
  })
})

test('U6: implement start с субагентом отклоняется без создания состояния', () => {
  const cwd = setup('{"sidecar":{"implement":{"agent":"subagent"}}}')
  writeFileSync(join(cwd, 'plan.md'), '# План')
  const cli = fileURLToPath(new URL('../cli/main.mts', import.meta.url))
  const run = spawnSync(process.execPath, [cli, 'implement', 'start', 'plan.md'], { cwd, encoding: 'utf8' })
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /только для review/)
  assert.ok(!existsSync(join(cwd, '.sidecar-implement')))
})

test('U7: без CLI implement по-прежнему требует codex', () => {
  withBins([], () => assert.throws(
    () => resolveProfile({ cwd: setup('{"sidecar":{"profile":"codex"}}'), role: 'implement', flags: {} }),
    CODEX_MISSING,
  ))
})
```

В `review.test.mts` тест `next без sidecar-конфига → needs_choice` не должен зависеть от машины: заменить `const { cwd, doc } = repoWithDoc(t)` на `const { cwd, doc, fake } = repoWithDoc(t)` и `call(cwd, null, ['next', doc])` на `call(cwd, fake, ['next', doc])`.

Run: `node --test plugins/kit/tools/sidecar/test/profiles.test.mts`
Expected: FAIL у U1 (`unknown agent "subagent"` / `unknown profile "subagent"`), U2 (`codex` недоступен), U3 (`needsChoice` равен `true`), U5 (`unknown agent "subagent"` вместо ошибки о `codex`), U6 (`unknown profile ""` вместо «только для review»). U4, U7 — защитные, зелёные уже на исходном коде.

<!-- plan-review:end -->

<!-- plan-review:implementation -->

- [ ] **Step 2: `subagent` в существующей цепочке `resolveProfile`**

После `export type Role`:

```ts
export const SUBAGENT = 'subagent'
export type ReviewerId = BackendId | typeof SUBAGENT
```

В `ResolvedProfile` заменить `agent: BackendId` на `agent: ReviewerId`. Заменить объявление `BUILTIN`:

```ts
const BUILTIN: Record<ReviewerId, Record<string, unknown>> = { codex: { agent: 'codex' }, claude: { agent: 'claude' }, opencode: { agent: 'opencode' }, [SUBAGENT]: { agent: SUBAGENT } }
```

Перед `export function resolveProfile`:

```ts
const noCli = () => !BACKEND_IDS.some(backendAvailable)

const subagentResolution = (): Resolution => ({ needsChoice: false, profile: {
  profile: SUBAGENT, agent: SUBAGENT, model: null, effort: ROLE_DEFAULTS.review.effort,
  timeoutMin: null, maxCheckpoints: null, extra: {},
} })
```

В `resolveProfile`:

```ts
  // Было: const backendFlag = str(flags.backend) ?? str(roleCfg.agent) ?? null
  // --backend называет только CLI; субагент выбирается профилем или конфигом.
  if (str(flags.backend) === SUBAGENT) fail(`--backend принимает ${BACKEND_IDS.join('|')}; субагент выбирается --profile=${SUBAGENT}`)
  // Между профилем из флага и агентом роли субагент не подменяет CLI и не подменяется им.
  const flagProfile = str(flags.profile)
  const ignoreRoleAgent = flagProfile !== null && (flagProfile === SUBAGENT || str(roleCfg.agent) === SUBAGENT)
  const backendFlag = str(flags.backend) ?? (ignoreRoleAgent ? null : str(roleCfg.agent))
```

Строку `const effectiveName = ...` заменить, чтобы агент роли без имени профиля находил встроенный `subagent`:

```ts
  const effectiveName = name ?? (backendFlag !== null && Object.hasOwn(BUILTIN, backendFlag) ? backendFlag : '')
```

Первой строкой внутри `if (name === null && backendFlag === null) {`:

```ts
    if (role === 'review' && noCli()) return subagentResolution()
```

Заменить две строки

```ts
  if (!BACKEND_IDS.includes(agent)) fail(`profile "${effectiveName}": unknown agent "${agent}" (known: ${BACKEND_IDS.join(', ')})`)
  if (!backendAvailable(agent)) fail(`sidecar agent «${agent}» недоступен`, { hint: getBackend(agent).installHint })
```

на

```ts
  if (agent === SUBAGENT) {
    if (role !== 'review') fail(`агент «${SUBAGENT}» поддержан только для review`)
    return subagentResolution()
  }
  if (!BACKEND_IDS.includes(agent)) fail(`profile "${effectiveName}": unknown agent "${agent}" (known: ${BACKEND_IDS.join(', ')})`)
  if (!backendAvailable(agent)) {
    // Fallback только когда выбор пришёл из конфига и на машине нет ни одного CLI.
    if (role === 'review' && !str(flags.profile) && !str(flags.backend) && noCli()) return subagentResolution()
    fail(`sidecar agent «${agent}» недоступен`, { hint: getBackend(agent).installHint })
  }
```

Тип приведения `const agent = (...) as BackendId` заменить на `as ReviewerId`, а ниже по функции, где `agent` передаётся в `getBackend`, он уже сужен до `BackendId`.

В `implement/loop.mts` в вызове `initState` заменить `agent: resolution.profile.agent,` на:

```ts
      agent: resolution.profile.agent as BackendId, // для implement резолвер не возвращает subagent
```

<!-- plan-review:end -->

<!-- plan-review:tests -->

- [ ] **Step 3: Зелёный прогон профилей**

Run: `node --test plugins/kit/tools/sidecar/test/profiles.test.mts`
Expected: PASS.

- [ ] **Step 4: Тест выдачи задания (U8)**

Файл `test/handoff.test.mts`. Агентские процессы не запускаются, отчёт пишет сам тест.

```ts
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { tmp } from './helpers.mts'

const cli = fileURLToPath(new URL('../src/review/cli.mts', import.meta.url))
const MISSING = '/nonexistent/sidecar-bin'
const env = { ...process.env, SIDECAR_BIN_CODEX: MISSING, SIDECAR_BIN_CLAUDE: MISSING, SIDECAR_BIN_OPENCODE: MISSING }
const ISSUES = '- **Severity**: high\n- **Location**: раздел 1\n\nVERDICT: ISSUES_REMAIN\n'
const CLEAN = 'VERDICT: NO_MAJOR_ISSUES\n'

function repo(t: TestContext) {
  const cwd = tmp('sidecar-handoff')
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(join(cwd, 'docs'), { recursive: true })
  writeFileSync(join(cwd, 'docs', 'x.md'), '# Doc')
  const call = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' })
  const json = (...args: string[]) => {
    const run = call(...args)
    assert.equal(run.status, 0, run.stderr)
    return JSON.parse(run.stdout)
  }
  const next = (...flags: string[]) => json('next', 'docs/x.md', ...flags)
  const report = (path: string, text: string) => writeFileSync(join(cwd, path), text)
  const read = (path: string) => readFileSync(join(cwd, path), 'utf8')
  return { cwd, call, json, next, report, read }
}

test('U8: первый вызов возвращает задание', (t) => {
  const r = repo(t)
  const out = r.next()
  assert.deepEqual([out.handoff, out.agent, out.iter], [true, 'subagent', 1])
  assert.match(r.read(out.prompt_path), /docs\/x\.md/)
  assert.ok(!existsSync(join(r.cwd, out.report_path)))
})
```

Run: `node --test plugins/kit/tools/sidecar/test/handoff.test.mts`
Expected: FAIL — `Cannot read properties of undefined (reading 'transient')`: петля запускает CLI-адаптер, которого у субагента нет. Другая ошибка (например, `doc not found`) означает проблему фикстуры.

<!-- plan-review:end -->

<!-- plan-review:implementation -->

- [ ] **Step 5: Выдача задания и ветка в `cmdNext`**

Новый `review/handoff.mts`, первая версия:

```ts
// Ревью субагентом хоста: тул не может запустить его сам, поэтому выдаёт задание и принимает отчёт.
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { buildInitialPrompt } from './prompts.mts'

export interface HandoffInput {
  doc: { abs: string; rel: string; cwd: string }
  dir: string
  state: any
  iter: number
  maxRetries: number
  hasVerdict: (text: string) => boolean
}

export type HandoffStep =
  | { done: true; reportPath: string; retries: number }
  | { done: false; task: Record<string, unknown> }

export function handoffIteration({ doc, dir, state, iter }: HandoffInput): HandoffStep {
  const promptPath = join(dir, `iter-${iter}-prompt.md`)
  const report = join(dir, `iter-${iter}-report-${randomUUID().slice(0, 8)}.md`)
  writeFileSync(promptPath, buildInitialPrompt(doc.rel, state.focus, state.doc_type))
  return { done: false, task: {
    handoff: true, agent: 'subagent', iter, max: state.max,
    prompt_path: relative(doc.cwd, promptPath),
    report_path: relative(doc.cwd, report),
    state_dir: relative(doc.cwd, dir),
  } }
}
```

В `review/loop.mts` добавить `import { handoffIteration } from './handoff.mts'`, а импорт из `../profiles.mts` расширить: `import { resolveOrAsk, saveChoiceFlag, SUBAGENT, type Resolution } from '../profiles.mts'`.

В `initState` тип `agent: BackendId` заменить на `agent: ReviewerId` (добавить `type ReviewerId` в тот же импорт).

Таймаут у субагента не действует. Заменить

```ts
    const timeoutMs = resolveTimeoutMs({ flags, profileTimeoutMin, defaultMin: DEFAULT_TIMEOUT_MIN, hardMin: HARD_TIMEOUT_MIN })
```

на

```ts
    const isSubagent = (state?.agent ?? resolution?.profile.agent) === SUBAGENT
    const timeoutMs = isSubagent ? 0 : resolveTimeoutMs({ flags, profileTimeoutMin, defaultMin: DEFAULT_TIMEOUT_MIN, hardMin: HARD_TIMEOUT_MIN })
```

Удалить строки `const agent = (state.agent ?? resolution!.profile.agent) as BackendId` и `const backend = getBackend(agent)` перед «Determine iteration», оставив вместо них:

```ts
    const agent = state.agent ?? resolution!.profile.agent
```

Всё от `// Build prompt for this iteration.` до конца цикла `for (;;)` заменить на:

```ts
    let reportPath: string
    let attempt = 0

    if (agent === SUBAGENT) {
      const step = handoffIteration({
        doc: docInfo, dir: stateDir.dir, state, iter: candidateIter,
        maxRetries: MAX_AUTO_RETRIES, hasVerdict: (text) => parseVerdict(text) !== null,
      })
      saveState(stateDir, state)
      if (!step.done) {
        process.stdout.write(JSON.stringify({ ...step.task, ...(saved_path !== undefined ? { saved_path } : {}) }) + '\n')
        return
      }
      reportPath = step.reportPath
      attempt = step.retries
    } else {
      const backend = getBackend(agent as BackendId)
      const prompt = candidateIter === 1
        ? buildInitialPrompt(docInfo.rel, state.focus, state.doc_type)
        : buildFollowupPrompt(docInfo.rel, state.iter_notes ?? [], state.doc_type)

      // Invoke the backend. A transient stream error or a turn that ends without a verdict is retried in the same
      // session (up to MAX_AUTO_RETRIES in total) before the failure/empty verdict is surfaced.
      let result
      let currentPrompt = prompt
      for (;;) {
        try {
          result = await runBackend({
            backendId: agent as BackendId,
            cwd: docInfo.cwd,
            timeoutMs,
            // Reuse session_id whenever it's set — covers N>=2 (warm context)
            // and iter-1 retries after a crash (preserve reasoning).
            session: state.session_id ?? null,
            prompt: currentPrompt,
            mode: 'read',
            model: state.model,
            effort: state.effort,
            extra: state.adapter_extra ?? {},
            paths: {
              prompt: join(stateDir.dir, `iter-${candidateIter}-prompt.md`),
              report: join(stateDir.dir, `iter-${candidateIter}-report.md`),
              stdout: join(stateDir.dir, `iter-${candidateIter}-stdout.jsonl`),
              settings: join(stateDir.dir, `iter-${candidateIter}-claude-settings.json`),
            },
            jobId: process.env.DEV_KIT_DOC_REVIEW_JOB,
            usageFile: join(stateDir.dir, 'token-usage.jsonl'),
            iteration: candidateIter,
          })
        } catch (err: any) {
          // Persist any captured session id so a resume is still possible.
          if (err.capturedSessionId && !state.session_id) {
            state.session_id = err.capturedSessionId
            saveState(stateDir, state)
          }
          if (attempt < MAX_AUTO_RETRIES && isTransient(backend, err)) {
            attempt++
            process.stderr.write(`transient stream error from the model backend, retrying (${attempt}/${MAX_AUTO_RETRIES})\n`)
            continue
          }
          // hint не пишем здесь: финальный throw закрывает диспетчер cli/main.mts — он печатает
          // «sidecar: …» и «hint: …» ровно один раз. Иначе в stderr был бы двойной hint.
          throw err
        }

        if (result.session && !state.session_id) state.session_id = result.session
        const hasVerdict = parseVerdict(readFileSync(result.reportPath, 'utf8')) !== null
        if (hasVerdict || !state.session_id || attempt >= MAX_AUTO_RETRIES) break
        attempt++
        process.stderr.write(`report has no VERDICT line (turn ended early), asking the model to continue (${attempt}/${MAX_AUTO_RETRIES})\n`)
        saveState(stateDir, state)
        currentPrompt = NO_VERDICT_NUDGE
      }
      reportPath = result.reportPath
    }
```

В том же месте, где петля пишет `state.pending_iter = null` после разбора отчёта, добавить строку `delete state.handoff`.

Ниже заменить `parseReport(result.reportPath)` на `parseReport(reportPath)` и `relative(docInfo.cwd, result.reportPath)` на `relative(docInfo.cwd, reportPath)`.

<!-- plan-review:end -->

<!-- plan-review:tests -->

- [ ] **Step 6: Зелёный U8, затем тесты приёма отчёта (U9–U13)**

Run: `node --test plugins/kit/tools/sidecar/test/handoff.test.mts`
Expected: PASS (U8).

Дописать в `handoff.test.mts`:

```ts
test('U9: повторный вызов без отчёта не тратит итерацию', (t) => {
  const r = repo(t)
  const first = r.next()
  assert.deepEqual(r.next(), first)
  assert.deepEqual(r.next(), first)
})

test('U10: готовый отчёт даёт обычный результат', (t) => {
  const r = repo(t)
  r.report(r.next().report_path, ISSUES)
  const out = r.next()
  assert.deepEqual([out.verdict, out.converged, out.blocking_count, out.iter, out.agent], ['ISSUES_REMAIN', false, 1, 1, 'subagent'])
})

test('U11: отчёт без вердикта запрашивается заново', (t) => {
  const r = repo(t)
  const first = r.next()
  r.report(first.report_path, 'Сначала дочитаю.')
  const again = r.next()
  assert.deepEqual([again.handoff, again.iter], [true, 1])
  assert.match(r.read(again.prompt_path), /without a VERDICT line/)
  assert.notEqual(again.report_path, first.report_path)
  assert.ok(!existsSync(join(r.cwd, again.report_path)))
  assert.equal(r.read(first.report_path), 'Сначала дочитаю.')
})

test('U12: после лимита повторов возвращается verdict=null', (t) => {
  const r = repo(t)
  let out = r.next()
  for (let attempt = 0; attempt < 3; attempt++) {
    r.report(out.report_path, 'без вердикта')
    out = r.next()
  }
  assert.deepEqual([out.handoff, out.verdict, out.auto_retries], [undefined, null, 2])
})

test('U13: отчёт по старой версии документа отбрасывается, даже опоздавший', (t) => {
  const r = repo(t)
  const first = r.next()
  writeFileSync(join(r.cwd, 'docs', 'x.md'), '# Doc v2')
  r.report(first.report_path, CLEAN)
  const second = r.next()
  assert.deepEqual([second.handoff, second.iter, second.converged], [true, 1, undefined])
  assert.notEqual(second.report_path, first.report_path)
  r.report(first.report_path, CLEAN)
  assert.deepEqual(r.next(), second)
})
```

Run: `node --test plugins/kit/tools/sidecar/test/handoff.test.mts`
Expected: FAIL U9–U13 — каждый вызов выдаёт новый `report_path`, отчёт не принимается.

<!-- plan-review:end -->

<!-- plan-review:implementation -->

- [ ] **Step 7: Приём отчёта**

В `review/handoff.mts` импорт из `node:crypto` — `{ createHash, randomUUID }`, из `node:fs` — `{ copyFileSync, existsSync, readFileSync, writeFileSync }`. Заменить функцию:

```ts
const NO_VERDICT_NOTE = `\n\nAn earlier reply to this task came back without a VERDICT line. Reply with the complete review, not an announcement of what you are going to do.`

export function handoffIteration({ doc, dir, state, iter, maxRetries, hasVerdict }: HandoffInput): HandoffStep {
  const docHash = createHash('sha256').update(readFileSync(doc.abs)).digest('hex')
  // Путь отчёта свой у каждой выдачи: опоздавший ответ прошлого субагента не будет принят.
  const issue = (retries: number) => ({ iter, doc_hash: docHash, retries, report: `iter-${iter}-report-${randomUUID().slice(0, 8)}.md` })
  let pending = state.handoff?.iter === iter && state.handoff.doc_hash === docHash ? state.handoff : null

  if (pending && existsSync(join(dir, pending.report))) {
    const received = join(dir, pending.report)
    if (hasVerdict(readFileSync(received, 'utf8')) || pending.retries >= maxRetries) {
      const reportPath = join(dir, `iter-${iter}-report.md`)
      // Копия, а state.handoff чистит петля вместе с вердиктом: после сбоя тот же отчёт примется снова.
      copyFileSync(received, reportPath)
      return { done: true, reportPath, retries: pending.retries }
    }
    pending = issue(pending.retries + 1)
  }

  pending ??= issue(0)
  state.handoff = pending
  const promptPath = join(dir, `iter-${iter}-prompt.md`)
  const prompt = buildInitialPrompt(doc.rel, state.focus, state.doc_type)
  writeFileSync(promptPath, pending.retries ? prompt + NO_VERDICT_NOTE : prompt)

  return { done: false, task: {
    handoff: true, agent: 'subagent', iter, max: state.max,
    prompt_path: relative(doc.cwd, promptPath),
    report_path: relative(doc.cwd, join(dir, pending.report)),
    state_dir: relative(doc.cwd, dir),
  } }
}
```

<!-- plan-review:end -->

<!-- plan-review:tests -->

- [ ] **Step 8: Зелёный U9–U13, затем тесты `--background` (U14, U15)**

Run: `node --test plugins/kit/tools/sidecar/test/handoff.test.mts`
Expected: PASS.

Дописать:

```ts
test('U14: --background не создаёт фоновую задачу', (t) => {
  const r = repo(t)
  const task = r.next('--background')
  assert.equal(task.handoff, true)
  r.report(task.report_path, CLEAN)
  assert.equal(r.next('--background').verdict, 'NO_MAJOR_ISSUES')
  assert.ok(!existsSync(join(r.cwd, task.state_dir, 'active-job.json')))
})

test('U15: новая итерация требует решения по прошлым замечаниям', (t) => {
  const r = repo(t)
  r.report(r.next().report_path, ISSUES)
  r.next()
  const run = r.call('next', 'docs/x.md', '--background')
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /record the response/)
  assert.ok(!existsSync(join(r.cwd, '.doc-review', 'x', 'iter-2-prompt.md')))
})
```

Run: `node --test plugins/kit/tools/sidecar/test/handoff.test.mts`
Expected: FAIL U14 (ответ `{result: "pending", id}` вместо задания), U15 (код выхода 0).

<!-- plan-review:end -->

<!-- plan-review:implementation -->

- [ ] **Step 9: Синхронный `--background`**

В `review/loop.mts` расширить импорт из `../profiles.mts` функцией `resolveProfile` и перед `export async function cmdNext` добавить:

```ts
// Нужно диспетчеру: у субагента нет фоновой задачи. Ошибку разрешения профиля покажет обычный путь.
export function usesSubagent(docInfo: { cwd: string }, stateDir: { dir: string }, flags: Record<string, string | boolean>): boolean {
  const state = loadState(stateDir)
  if (state) return state.agent === SUBAGENT
  try {
    const resolution = resolveProfile({ cwd: docInfo.cwd, role: 'review', flags })
    return !resolution.needsChoice && resolution.profile.agent === SUBAGENT
  } catch {
    return false
  }
}

// Та же проверка, что делает startReview для фоновых задач CLI.
export function requireRecordedResponse(stateDir: { dir: string }): void {
  const state = loadState(stateDir)
  if (state?.last_verdict?.verdict !== 'ISSUES_REMAIN' || state.iter >= state.max) return
  if (!state.iter_notes?.some((note: any) => note.iter === state.iter)) {
    fail('record the response to the previous review before starting a new iteration')
  }
}
```

В `review/cli.mts` добавить в импорт из `./loop.mts` `requireRecordedResponse, usesSubagent` и в ветке `if (sub === 'next')` сразу после `const argv = args.filter(...)`:

```ts
        if (usesSubagent(doc, { dir }, flags)) {
          requireRecordedResponse({ dir })
          await cmdNext(argv)
          return
        }
```

<!-- plan-review:end -->

<!-- plan-review:tests -->

- [ ] **Step 10: Зелёный U14–U15, затем полный цикл и промпт (U16, U17)**

Run: `node --test plugins/kit/tools/sidecar/test/handoff.test.mts`
Expected: PASS.

Дописать:

```ts
test('U16: полный цикл доходит до сходимости', (t) => {
  const r = repo(t)
  r.report(r.next().report_path, ISSUES)
  r.next()
  r.json('record-iteration', 'docs/x.md', '--note=исправил раздел 1')
  const second = r.next('--background')
  assert.equal(second.iter, 2)
  r.report(second.report_path, CLEAN)
  const out = r.next('--background')
  assert.deepEqual([out.iter, out.converged], [2, true])
  const finished = r.json('finish', 'docs/x.md', '--reason=converged')
  assert.equal(finished.state.status, 'converged')
  assert.match(r.read(finished.summary_path), /agent=subagent/)
})

for (const [type, lens] of [['plan', /\*\*implementation plan\*\*/], ['test-plan', /\*\*test plan\*\*/], ['design', /\*\*design doc\*\*/]] as const) {
  test(`U17: промпт второй итерации самодостаточен (${type})`, (t) => {
    const r = repo(t)
    r.report(r.next(`--type=${type}`).report_path, ISSUES)
    r.next()
    r.json('record-iteration', 'docs/x.md', '--note=исправил раздел X')
    const prompt = r.read(r.next().prompt_path)
    assert.match(prompt, lens)
    assert.match(prompt, /iter-1-report\.md/)
    assert.match(prompt, /исправил раздел X/)
    assert.match(prompt, /Verify that each previous critical\/high finding is fixed/)
    assert.doesNotMatch(prompt, /in your context/)
  })
}
```

Run: `node --test plugins/kit/tools/sidecar/test/handoff.test.mts`
Expected: FAIL U17 — в промпте второй итерации нет пути к прошлому отчёту. U16 — защитный, уже зелёный.

<!-- plan-review:end -->

<!-- plan-review:implementation -->

- [ ] **Step 11: Самодостаточный промпт**

В конец `review/prompts.mts`:

```ts
// Субагент хоста не продолжает сессию, поэтому каждое задание самодостаточно.
export function buildSubagentPrompt(docRel: string, focus: string | null, docType: string, iterNotes: any[], previousReport: string | null): string {
  const initial = buildInitialPrompt(docRel, focus, docType)
  if (!previousReport) return initial
  return `${initial}

## Follow-up round

This document was reviewed before, and you have not seen the earlier rounds. Read the previous report first: ${previousReport}
The author's notes on that round: ${iterNotes.at(-1)?.note ?? '(none recorded)'}

Verify that each previous critical/high finding is fixed. A finding the author rejected with a reason stays closed unless the reason is factually wrong. Report a new critical/high finding only for a real defect of the current text. End with the verdict line described above.`
}
```

В `review/handoff.mts` импорт `buildInitialPrompt` заменить на `buildSubagentPrompt`, а строку `const prompt = ...` на:

```ts
  const previous = iter > 1 ? relative(doc.cwd, join(dir, `iter-${iter - 1}-report.md`)) : null
  const prompt = buildSubagentPrompt(doc.rel, state.focus, state.doc_type, state.iter_notes ?? [], previous)
```

<!-- plan-review:end -->

<!-- plan-review:tests -->

- [ ] **Step 12: Зелёный прогон**

Run: `node --test plugins/kit/tools/sidecar/test/handoff.test.mts`
Expected: PASS.

<!-- plan-review:end -->

<!-- plan-review:implementation -->

### Task 2: Результат `review-handoff` в flow

**Test IDs:** U18, U19, U20, U21, U22

**Files:**
- Modify: `plugins/kit/tools/flow/src/runners.mts`, `review.mts`, `types.mts`, `format.mts`, `wait.mts`
- Modify: `plugins/kit/tools/flow/test/runners-support.mts`
- Test: `plugins/kit/tools/flow/test/review-handoff.test.mts` (новый)

**Interfaces:**
- Consumes: JSON задания из Task 1.
- Produces: `ReviewHandoff { handoff: true; agent: 'subagent'; iter: number; promptPath: string; reportPath: string }`; ответ `flow submit` с `result: 'review-handoff'`, код выхода 2. Пути относительны корня репозитория.

<!-- plan-review:end -->

<!-- plan-review:tests -->

- [ ] **Step 1: Write the failing test**

В `runners-support.mts` импортировать тип `ReviewHandoff` и заменить `review?: ReviewOutcome[] | Error` на `review?: (ReviewOutcome | ReviewHandoff)[] | Error`.

Слой unit, файл `test/review-handoff.test.mts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { skipStage } from '../src/flow.mts'
import { defaultRunners } from '../src/runners.mts'
import type { ReviewHandoff, ReviewOutcome, Runners } from '../src/runners.mts'
import { submitDraft } from '../src/submit.mts'
import { begin, closeThrough, expectOk, tempRoot } from './support.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'

const NOW = new Date(2026, 11, 7)
const TEST_PLAN = ['# Тест-план', '', '## R1 · Требование', '', '**U1 · поведение**  [unit]', '- Дано: вход', '- Когда: вызов', '- Тогда: результат', '- Ловит: поломку', ''].join('\n')
const PLAN = ['# План реализации', '> **For agentic workers:** Выполнить шаги.', '## Global Constraints', 'Правило minimal-change обязательно.', '## Тест-кейсы', '**U1 · Поведение** [unit]', '### Task 1: Добавить поддержку', '**Test IDs:** U1', '- [ ] Изменить рабочий код.', ''].join('\n\n')
const TASK: ReviewHandoff = { handoff: true, agent: 'subagent', iter: 1, promptPath: '.doc-review/x/iter-1-prompt.md', reportPath: '.doc-review/x/iter-1-report-ab.md' }
const outcome = (over: Partial<ReviewOutcome>): ReviewOutcome => ({ iter: 1, max: 3, verdict: 'ISSUES_REMAIN', converged: false, blocking: 1, reportPath: '.doc-review/x/iter-1-report.md', atCap: false, ...over })

function writeDraft(root: string, name: string, content: string): string {
  const path = join(root, 'tmp', 'drafts', name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

function atTestPlan() {
  const root = tempRoot()
  begin(root, 'A2')
  closeThrough(root, 'A2', 'spec')
  seedRules(root)
  return { root, path: writeDraft(root, 'a2-test-plan.md', TEST_PLAN) }
}

function atPlan() {
  const root = tempRoot()
  begin(root, 'A2')
  closeThrough(root, 'A2', 'spec')
  expectOk(skipStage({ root, id: 'A2', stage: 'test-plan', reason: 'combined: одна задача' }))
  seedRules(root)
  writeDraft(root, 'a2-plan.md', PLAN)
  return { root }
}

const submit = (root: string, runners: Runners) => submitDraft({ root, cwd: root, id: 'A2', runners, now: NOW }) as unknown as Record<string, string>

test('U18: задание превращается в review-handoff', () => {
  const { root } = atPlan()
  const { runners, calls } = stubRunners({ review: [TASK] })

  const response = submit(root, runners)

  assert.deepEqual([response.result, response.stage, response.promptPath, response.reportPath], ['review-handoff', 'plan', TASK.promptPath, TASK.reportPath])
  assert.match(response.instruction, /flow submit/)
  assert.equal(calls.plannotator.length, 0)
})

test('U19: повторный submit не сбрасывает петлю', () => {
  const { root } = atTestPlan()
  const { runners } = stubRunners({ review: [TASK, outcome({})] })
  let resets = 0
  runners.review.reset = () => { resets++ }

  submit(root, runners)
  const response = submit(root, runners)

  assert.equal(response.result, 'review-feedback')
  assert.equal(resets, 1)
})

test('U20: сходимость ведёт к показу', () => {
  const { root } = atTestPlan()
  const { runners, calls } = stubRunners({ review: [TASK, outcome({ converged: true, verdict: 'NO_MAJOR_ISSUES', blocking: 0 })] })
  const finished: string[] = []
  runners.review.finish = ({ reason }) => { finished.push(reason) }

  submit(root, runners)
  const response = submit(root, runners)

  assert.equal(response.result, 'pending')
  assert.deepEqual(finished, ['converged'])
  assert.equal(calls.plannotator.length, 1)
})

test('U21: правка черновика между заданием и отчётом не блокирует стадию', () => {
  const { root, path } = atTestPlan()
  const { runners } = stubRunners({ review: [TASK, TASK] })

  submit(root, runners)
  writeFileSync(path, `${TEST_PLAN}\nУточнение.\n`)

  assert.equal(submit(root, runners).result, 'review-handoff')
})

test('U22: настоящий sidecar без CLI доводит flow до задания', (t) => {
  const { root } = atTestPlan()
  const keys = ['SIDECAR_BIN_CODEX', 'SIDECAR_BIN_CLAUDE', 'SIDECAR_BIN_OPENCODE']
  const saved = keys.map((key) => process.env[key])
  for (const key of keys) process.env[key] = '/nonexistent/sidecar-bin'
  t.after(() => keys.forEach((key, index) => {
    if (saved[index] === undefined) delete process.env[key]
    else process.env[key] = saved[index]
  }))
  const { runners } = stubRunners()

  const response = submit(root, { ...runners, review: defaultRunners.review })

  assert.equal(response.result, 'review-handoff', JSON.stringify(response))
  assert.equal(response.agent, 'subagent')
  assert.ok(existsSync(join(root, response.promptPath)))
  assert.ok(!existsSync(join(root, response.reportPath)))
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test plugins/kit/tools/flow/test/review-handoff.test.mts`
Expected: FAIL — U18–U21 получают `review-feedback` с пустыми полями или показ вместо `review-handoff`; U22 получает `blocked` «сайдкар не вернул идентификатор задачи фоновой итерации».

<!-- plan-review:end -->

<!-- plan-review:implementation -->

- [ ] **Step 3: `runners.mts`**

После `ReviewOutcome` добавить:

```ts
export interface ReviewHandoff {
  handoff: true
  agent: 'subagent'
  iter: number
  promptPath: string
  reportPath: string
}
```

В `Runners.review` заменить сигнатуры:

```ts
run(options: ReviewOptions): ReviewOutcome | ReviewHandoff
start?(options: ReviewOptions): string | ReviewOutcome | ReviewHandoff
```

`wait` не меняется: у субагента нет фоновой задачи. В `defaultRunners.review.start` заменить

```ts
      if (typeof out?.id !== 'string') throw new ReviewUnavailable('сайдкар не вернул идентификатор задачи фоновой итерации')
      return out.id
```

на

```ts
      // Без идентификатора задачи это синхронный ответ ревью субагентом: задание или готовый вердикт.
      return typeof out?.id === 'string' ? out.id : parseReviewOutcome(raw)
```

`parseReviewOutcome` теперь возвращает `ReviewOutcome | ReviewHandoff`; после проверки `needs_choice` добавить:

```ts
  if (out?.handoff === true) {
    if (typeof out.prompt_path !== 'string' || typeof out.report_path !== 'string' || !Number.isInteger(out.iter)) {
      throw new ReviewUnavailable('сайдкар вернул некорректное задание субагенту.')
    }
    return { handoff: true, agent: 'subagent', iter: out.iter, promptPath: out.prompt_path, reportPath: out.report_path }
  }
```

В `wait` к вызову `parseReviewOutcome(raw)` добавить `as ReviewOutcome`.

- [ ] **Step 4: `types.mts` и `format.mts`**

В `types.mts` рядом с `ReviewFeedbackResponse` добавить интерфейс и включить его в объединение `FlowResponse`:

```ts
export interface ReviewHandoffResponse {
  result: 'review-handoff'
  agent: 'subagent'
  task: string
  stage: DocumentStageName
  iter: number
  promptPath: string
  reportPath: string
  instruction: string
}
```

В `format.mts` в `EXIT_CODES` добавить `'review-handoff': 2`, а после строки про `review-feedback`:

```ts
  if (response.result === 'review-handoff') return `Ревью субагентом, итерация ${response.iter}: промпт ${response.promptPath}, отчёт ${response.reportPath}. ${response.instruction}`
```

- [ ] **Step 5: `review.mts`**

Добавить `ReviewHandoffResponse` в импорт типов и в тип результата `reviewDraft`. Заменить

```ts
      if (runners.start && runners.wait && progress?.status !== 'waiting') {
        save({ status: 'waiting', draft, draftHash: hash, jobId: runners.start(options) })
        return pending()
      }
      const result = progress?.status === 'waiting' && runners.wait
        ? runners.wait({ draft, cwd: root, id: progress.jobId, timeoutMs: 0 })
        : runners.run(options)
      if (!result) return pending()
```

на

```ts
      const background = runners.start && runners.wait && progress?.status !== 'waiting'
      const started = background ? runners.start!(options) : undefined
      if (typeof started === 'string') {
        save({ status: 'waiting', draft, draftHash: hash, jobId: started })
        return pending()
      }
      const result = started ?? (progress?.status === 'waiting' && runners.wait
        ? runners.wait({ draft, cwd: root, id: progress.jobId, timeoutMs: 0 })
        : runners.run(options))
      if (!result) return pending()
      if ('handoff' in result) {
        // Статус running сохраняет петлю: следующий submit не сбросит её и разберёт отчёт.
        save({ status: 'running', draft, draftHash: hash })
        const { agent, iter, promptPath, reportPath } = result
        return { response: {
          result: 'review-handoff', agent, task: state.id, stage, iter, promptPath, reportPath,
          instruction: 'Запустите субагента только на чтение с промптом из promptPath, дождитесь ответа, сохраните его дословно в reportPath и повторите flow submit с теми же аргументами. flow wait здесь не нужен. Пути — от корня репозитория. Не ревьюйте документ сами; если субагентов нет, остановитесь и сообщите, что ревью недоступно.',
        } }
      }
```

В `submit.mts` изменений нет: он уже возвращает `reviewed.response` как есть.

В `wait.mts` в `annotatedInstruction` во второй строке (стадии `test-plan` и `plan`) заменить `снова выполните flow submit и сразу после него flow wait.` на `снова выполните flow submit и действуйте по ответу: pending — flow wait, review-handoff — задание субагенту.`

<!-- plan-review:end -->

<!-- plan-review:tests -->

- [ ] **Step 6: Run test to verify it passes**

Run: `node --test plugins/kit/tools/flow/test/review-handoff.test.mts`
Expected: PASS.

<!-- plan-review:end -->

<!-- plan-review:implementation -->

### Task 3: Инструкции хосту, правило и роадмап

Только Markdown, тестов нет.

**Files:**
- Modify: `plugins/kit/skills/doc-review/SKILL.md`, `plugins/kit/skills/task-flow/SKILL.md`, `rules/skills/writing-test-plans.md`, `docs/kit-usability/2026-12-03-kit-usability-roadmap.md`

- [ ] **Step 1: `doc-review/SKILL.md`**

Во frontmatter `description` заменить `(backend agent from dev-conventions: codex | claude | opencode)` на `(backend agent from dev-conventions: codex | claude | opencode; a host subagent when none is installed)`.

Перед `## Git discipline` добавить раздел:

```markdown
## Ревьюер — субагент хоста

Если не установлен ни один CLI или выбран `sidecar.review.agent: "subagent"` (`--profile=subagent`), `next` вместо вердикта печатает задание: `{"handoff":true,"agent":"subagent","iter":N,"prompt_path":"…","report_path":"…"}`. Пути — от рабочей директории, откуда запущен тул.

1. Запусти субагента только на чтение. Задача для него — прочитать `prompt_path` и выполнить его.
2. Дождись ответа и сохрани его в `report_path` дословно: без сокращений, правок и своего вердикта.
3. Повтори ту же команду `next` с теми же аргументами. Дальше всё как обычно: 2b–2h. `review wait` здесь не нужен: задания с `id` нет.

Новое задание на ту же итерацию означает, что в отчёте не было строки `VERDICT:` или документ изменился: запусти нового субагента и пиши в новый `report_path`. Каждый промпт самодостаточен, продолжать прошлого субагента не нужно. Сам документ вместо субагента не ревьюй; если субагентов нет, сообщи, что ревью недоступно, и остановись.
```

В последнем абзаце файла заменить `Затем выполните \`review wait <doc>\`` на `Если ответ — задание с \`handoff: true\`, действуйте по разделу «Ревьюер — субагент хоста». Если в ответе есть \`id\`, выполните \`review wait <doc>\``.

- [ ] **Step 2: `task-flow/SKILL.md`**

В разделе «Как действовать по ответу» после пункта `review-feedback` добавить:

```markdown
- `review-handoff` — внешнего ревьюера нет, ревьюит ваш субагент: запустите его только на чтение с промптом из `promptPath`, дождитесь ответа, сохраните его дословно в `reportPath` (пути от корня репозитория) и повторите `flow submit` с теми же аргументами. `flow wait` не запускайте. Сами документ вместо субагента не ревьюйте; нет субагентов — остановитесь и сообщите, что ревью недоступно.
```

В «Цикле», пункт 4, строку про документы заменить на ``- документы (`spec`, `test-plan`, `plan`): `flow validate`, затем `flow submit`; при `pending` — `flow wait`, при `review-handoff` — задание субагенту;``.

В пункте `annotated` заменить `снова `flow submit` и сразу после него `flow wait`.` на `снова `flow submit` и действуйте по ответу: `pending` — `flow wait`, `review-handoff` — задание субагенту.`

В абзаце «Для Codex» заменить `Выполните один `flow wait`` на `При `pending` выполните один `flow wait``.

В «Жёстких правилах» заменить начало первого пункта

```markdown
- После **каждого** `flow submit` (первого и повторного, после замечаний) сразу выполняйте `flow wait` и не заканчивайте ход, пока он не вернул итог:
```

на

```markdown
- После **каждого** `flow submit`, вернувшего `pending` (первого и повторного, после замечаний), сразу выполняйте `flow wait` и не заканчивайте ход, пока он не вернул итог:
```

- [ ] **Step 3: `rules/skills/writing-test-plans.md`**

Заменить

```markdown
If `doc-review` or the selected sidecar CLI is unavailable, follow `rules/base/workflow-dependencies.md`; never fall back to a Claude subagent.
```

на

```markdown
If `doc-review` or the selected sidecar CLI is unavailable, follow `rules/base/workflow-dependencies.md`; a host subagent reviews only when the tool itself returns a handoff task, never by your own substitution.
```

- [ ] **Step 4: Роадмап, описание D8**

В заголовке пункта D8 заменить `fallback-агент «host-subagent», когда ни один бэкенд не поднялся` на `ревью субагентом хоста, когда не установлен ни один CLI`. Два подпункта заменить на:

```markdown
  - Только роль `review`, вручную и через `flow submit`; `implement` без CLI идёт через `subagent-driven-development`. Спека: `docs/kit-usability/steps/sidecar-subagent-fallback/2026-12-07-sidecar-subagent-fallback-design.md`.
  - Готово, когда: при недоступности всех CLI петля review проходит на субагенте хоста с прежним verdict-контрактом; конфиг позволяет выбрать этот режим явно (`sidecar.review.agent = "subagent"`).
```

### Итоговая проверка

- [ ] **Step 1: Полный прогон**

Run:

```bash
node --test 'plugins/kit/tools/sidecar/test/*.test.mts' 'plugins/kit/tools/flow/test/*.test.mts'
node --test 'tests/*.test.mjs' 'mods/*.test.mjs' 'rules/hooks/*.test.mjs' 'defaults/*.test.cjs'
claude plugin validate . && claude plugin validate plugins/kit
```

Expected: все тесты зелёные, обе проверки плагина проходят. Сборки, линтера и проверки типов в репозитории нет.

<!-- plan-review:end -->
