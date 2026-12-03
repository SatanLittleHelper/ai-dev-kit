# Конфигурируемый сайдкар (claude/codex/opencode) + локальные dev-conventions — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Общий тул `plugins/kit/tools/sidecar/` с петлями review/implement и переключаемым backend-агентом (`codex` | `claude` | `opencode`); выбор — из блока `sidecar` в dev-conventions, с новым оверрайд-файлом `.claude/dev-conventions.local.json`.

**Architecture:** Один CLI-тул (группы `review` и `implement`) заменяет `doc-review.mjs`, `codex-implement.mjs`, обе копии `profiles.mjs` и `background.mjs`. Различия трёх агентских CLI изолированы в backend-адаптерах (argv, парсинг session/report/usage, хинты). SKILL.md обоих скиллов — тонкие оркестраторы; `tools/flow` вызывает тот же тул вместо путей в скиллы.

**Tech Stack:** Node 24, без зависимостей, `.mts`, `node --test`.

Спека: `docs/kit-usability/steps/sidecar-backend-config/2026-12-03-sidecar-backend-config-design.md` (чекпоинт объединяет шаги D2+D3 роадмапа kit-usability).

## Global Constraints

- Node 24; `plugins/kit/tools/sidecar/` — нулевые npm-зависимости; все файлы `cli/main.mts`, `src/*.mts`, `test/*.test.mts`.
- Тесты тула: `node --test 'plugins/kit/tools/sidecar/test/*.test.mts'` (прогон из корня репозитория).
- JSON-контракты команд обратно совместимы с текущими скриптами: поля только добавляются (`agent`, `needs_choice`, `candidates`, `hint`…); stderr-текст и коды выхода сохранены (0 ok, 1 ошибка, 2 lock); ошибка дублируется в stdout как `{"ok":false,"error":"…","hint":"…"}`.
- Флаг `--agent=<name>` в `review next --background` остаётся меткой **хоста** (учёт); агент-бэкенд выбирается конфигом/флагами `--profile`/`--backend`.
- Сайдкар не трогает git, кроме унаследованных read-only вызовов (`rev-parse` в review-gitignore и implement `base_sha`).
- Секреты в конфиг не пишутся: только имя env-переменной (`envKey`); personal-значения — в `dev-conventions.local.json`.
- Отладочный env-флаг统一: `SIDECAR_DEBUG=1` печатает stack в stderr (вместо `DOC_REVIEW_DEBUG`/`CODEX_IMPLEMENT_DEBUG`).
- Пути бинарников бэкендов переопределяются env `SIDECAR_BIN_CODEX|SIDECAR_BIN_CLAUDE|SIDECAR_BIN_OPENCODE` (значение — путь, должен существовать) — это же позволяет тестам подсовывать fake-CLI без PATH.
- Имена state-корней: review — `.doc-review/<slug>/` (без изменений), implement — `.sidecar-implement/<slug>/` (новое; `.codex-implement/` не мигрируется).
- Коммиты: messages репозитория — русский, прошедшее время, conventional-scope (`feat(sidecar): Добавил …`). Никаких push/PR вне явного указания; PR делает стадия flow/хозяин в конце.
- Промпты review-lens и sentinel-протокол implement копируются из текущих скриптов **дословно** (паритет поведения codex-ветки).

---

### Task 1: Регистрация чекпоинта в роадмапе kit-usability

**Files:**
- Modify: `docs/kit-usability/2026-12-03-kit-usability-roadmap.md` (секции D2/D3)
- Modify: `docs/kit-usability/roadmap-state.json` (при необходимости — `dependsOn`)
- Create: `docs/kit-usability/steps/sidecar-backend-config/` (из `pick`)

**Interfaces:**
- Produces: шаг D2 в статусе in-progress со `stepFolder`, `specPath`; ветка шага, на которой живут остальные таски.

- [ ] **Step 1: Переписать формулировки D2/D3 в roadmap.md**

Заменить блок `- [ ] D2 — [skill] \`codex-implement\`: …` до `- [ ] D4` включительно-до-границы на:

```md
- [ ] D2 — [tool] `sidecar`: петли review/implement в общем туле, настраиваемый backend-агент (claude/codex/opencode), локальные dev-conventions (Jira: TBD) (est: 3–5д / agent: 1.5–3д)
  - Объединённый чекпоинт D2+D3 (решение владельца): спека `docs/kit-usability/steps/sidecar-backend-config/2026-12-03-sidecar-backend-config-design.md`. Хенд-офф/итерации/профили — в `tools/sidecar/cli/main.mts`; тела обоих скиллов нейтральны к агентам; `D1` остаётся отдельным шагом (своя конвенция + `update-ai-dev-kit`), этот шаг — первый фактический экземпляр паттерна.
  - Готово, когда: ready criteria спеки; тесты тула зелёные; flow-прогон ревью идёт без `--profile`.

- [ ] D3 — [skill] `doc-review`: цикл итераций и разбор verdict → CLI (Jira: TBD) — выполняется в том же чекпоинте, см. D2.
```

(у обоих шагов исчезает `(depends: D1)`; D2 и D3 теряют зависимость от D1)

- [ ] **Step 2: Синхронизировать состояние и проверить**

Run: `node plugins/kit/tools/roadmap/cli/main.mts validate`
Expected: `{"result":"ok"}`. Если validate ругается на dependsOn/заголовок — поправить `docs/kit-usability/roadmap-state.json` (шаги D2/D3: `dependsOn": []`, `title` как в md) до соответствия.

- [ ] **Step 3: Закоммитить**

```bash
git add docs/kit-usability/ && git commit -m "docs(roadmap): Переписал D2/D3 в объединённый чекпоинт sidecar-тула"
```

- [ ] **Step 4: Взять шаг**

Run: `node plugins/kit/tools/roadmap/cli/main.mts pick D2 --roadmap kit-usability --step-slug sidecar-backend-config`
Expected: `{"result":"ok", "branch":"…", "stepFolder":"docs/kit-usability/steps/sidecar-backend-config/", "flowCommand":"…"}`; рабочая ветка переключена на ветку шага (далее все коммиты идут в неё). Выполнить `flowCommand` из ответа (заводит flow-задачу шага) и продолжить.

- [ ] **Step 5: Отметить спеку**

Run: `node plugins/kit/tools/roadmap/cli/main.mts mark D2 --roadmap kit-usability --status spec-drafted --spec docs/kit-usability/steps/sidecar-backend-config/2026-12-03-sidecar-backend-config-design.md`
Expected: `{"result":"ok"}`. Затем `git add docs/kit-usability/roadmap-state.json && git commit -m "docs(roadmap): Взял шаг D2 (sidecar-тул), приложил спеку"`.

---

### Task 2: Каркас тула — common-примитивы

**Files:**
- Create: `plugins/kit/tools/sidecar/src/common.mts`, `plugins/kit/tools/sidecar/test/helpers.mts`
- Test: `plugins/kit/tools/sidecar/test/common.test.mts`

**Interfaces:**
- Produces (используются tasks 3–8):
  - `class SidecarError extends Error { exitCode: number; hint?: string }`
  - `parseArgs(args: string[]): { positional: string[]; flags: Record<string, string | boolean> }` — семантика как в текущих скриптах
  - `slugify(path: string, fallback: string): string`
  - `resolveTarget(pathArg: string, opts: { allowMissing?: boolean; label: 'doc'|'plan' }): { abs: string; rel: string; cwd: string }`
  - `stateDirFor(info, stateRoot: string, pathKey: 'doc_path'|'plan_path'): { slug: string; dir: string; root: string }`
  - `loadState(dir): any|null`, `saveState(dirObj, state)`, `acquireLock(dirObj): () => void`, `pidIsAlive(n)`
  - `ensureGitignore(cwd, entry)`, `inGitRepo(cwd)`, `headSha(cwd)`

- [ ] **Step 1: Написать падающий тест**

```ts
// test/helpers.mts
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
export const tmp = (prefix = 'sidecar') => mkdtempSync(join(tmpdir(), `${prefix}-`))
```

`test/common.test.mts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs, slugify, stateDirFor, SidecarError } from '../src/common.mts'
import { tmp } from './helpers.mts'

test('parseArgs: ключи через =, пробелом, булевы; позиционные', () => {
  const r = parseArgs(['doc.md', '--max=3', '--focus', 'text here', '--background'])
  assert.deepEqual(r.positional, ['doc.md'])
  assert.equal(r.flags.max, '3'); assert.equal(r.flags.focus, 'text here'); assert.equal(r.flags.background, true)
})

test('slugify: кириллица и длина', () => {
  assert.equal(slugify('docs/2026-12-03-Мой-План.md', 'doc'), '2026-12-03')
  assert.match(slugify('привет.md', 'doc'), /^[a-z0-9-]*$/)
})

test('stateDirFor: коллизия слага дополняется хэшем и зависит от pathKey', () => {
  const cwd = tmp(); const root = join(cwd, '.doc-review')
  const a = stateDirFor({ abs: join(cwd, 'a-plan.md'), rel: 'a-plan.md', cwd }, '.doc-review', 'doc_path')
  mkdirSync(a.dir, { recursive: true })
  writeFileSync(join(a.dir, 'state.json'), JSON.stringify({ doc_path: 'a-plan.md' }))
  assert.equal(a.slug, 'a-plan')
  const b = stateDirFor({ abs: join(cwd, 'b/a-plan.md'), rel: 'b/a-plan.md', cwd }, '.doc-review', 'doc_path')
  assert.match(b.slug, /^a-plan-[0-9a-f]{6}$/)
})

test('SidecarError несёт exitCode и hint', () => {
  const e = new SidecarError('boom', { exitCode: 2, hint: 'do x' })
  assert.equal(e.exitCode, 2); assert.equal(e.hint, 'do x')
})
```

- [ ] **Step 2: Убедиться, что падает**

Run: `node --test plugins/kit/tools/sidecar/test/common.test.mts`
Expected: FAIL (`Cannot find module …/src/common.mts`).

- [ ] **Step 3: Реализовать**

`src/common.mts` — дословный перенос примитивов из `plugins/kit/skills/doc-review/scripts/doc-review.mjs` (функции `parseArgs`, `slugify`, `resolveDocPath`, `stateDirFor`, `loadState`, `saveState`, `acquireLock`, `pidIsAlive`, `ensureGitignore`, `inGitRepo`) и из `codex-implement.mjs` (`resolvePlanPath`, `headSha` = `currentHeadSha`), с обобщением:

```ts
export class SidecarError extends Error {
  exitCode: number
  hint?: string
  capturedSessionId?: string | null
  stdoutPath?: string
  constructor(message: string, opts: { exitCode?: number; hint?: string } = {}) {
    super(message)
    this.exitCode = opts.exitCode ?? 1
    this.hint = opts.hint
  }
}
export const fail = (message: string, opts?: { exitCode?: number; hint?: string }): never => { throw new SidecarError(message, opts) }

// все прежние die(...) → fail(...); сообщения сохранить слово в слово (тесты и доверие пользователей)
export function resolveTarget(pathArg: string, { allowMissing = false, label }: { allowMissing?: boolean; label: 'doc' | 'plan' }) { /* тело resolveDocPath, где 'doc not found' = `${label} not found: ${pathArg}` */ }
export function slugify(p: string, fallback: string) { /* как сегодня, но fallback параметром ('doc' | 'plan') */ }
export function stateDirFor(info: { abs: string; rel: string; cwd }, stateRoot: string, pathKey: 'doc_path' | 'plan_path') { /* тело stateDirFor, STATE_ROOT и doc_path/plan_path параметрами */ }
```

`acquireLock` — взять версию doc-review (строже: `wx`-флаг, stale-pid回收), она используется обеими петлями.

- [ ] **Step 4: Прогнать тесты**

Run: `node --test plugins/kit/tools/sidecar/test/common.test.mts`
Expected: PASS (4 теста).

- [ ] **Step 5: Закоммитить**

```bash
git add plugins/kit/tools/sidecar/ && git commit -m "feat(sidecar): Завёл каркас тула с общими примитивами (args, slug, state, lock)"
```

---

### Task 3: Загрузчик dev-conventions с локальным оверрайдом

**Files:**
- Create: `plugins/kit/tools/sidecar/src/config.mts`
- Test: `plugins/kit/tools/sidecar/test/config.test.mts`

**Interfaces:**
- Consumes: `SidecarError` (task 2).
- Produces: `PROJECT_CONFIG_FILE`, `LOCAL_CONFIG_FILE`, `loadDevConventions(cwd): DevConventions`, `section(conv, key)`, `deepMerge`.

- [ ] **Step 1: Написать падающий тест**

`test/config.test.mts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadDevConventions, section } from '../src/config.mts'
import { tmp } from './helpers.mts'

const setup = (project?: string, local?: string) => {
  const cwd = tmp(); mkdirSync(join(cwd, '.claude'), { recursive: true })
  if (project !== undefined) writeFileSync(join(cwd, '.claude/dev-conventions.json'), project)
  if (local !== undefined) writeFileSync(join(cwd, '.claude/dev-conventions.local.json'), local)
  return cwd
}

test('нет файлов — пустой конфиг', () => assert.deepEqual(section(loadDevConventions(setup()), 'sidecar'), {}))
test('local глубоковито переопределяет project', () => {
  const cwd = setup('{"ticketPrefix":"T","sidecar":{"profile":"codex","review":{"timeoutMin":20}}}',
                   '{"sidecar":{"review":{"agent":"claude","timeoutMin":30}}}')
  const conv = loadDevConventions(cwd)
  assert.equal(section(conv, 'sidecar').review.agent, 'claude')
  assert.equal(section(conv, 'sidecar').review.timeoutMin, 30)
  assert.equal(section(conv, 'sidecar').profile, 'codex')   // сохранилось из проектного
  assert.equal(conv.config.ticketPrefix, 'T')
})
test('массивы заменяются целиком, scalars local побеждает', () => {
  const cwd = setup('{"a":[1,2],"b":1}', '{"a":[3],"b":2}')
  const c = loadDevConventions(cwd).config
  assert.deepEqual(c.a, [3]); assert.equal(c.b, 2)
})
test('битый local — ошибка с путём файла; проект не трогается', () => {
  const cwd = setup('{"x":1}', '{oops')
  assert.throws(() => loadDevConventions(cwd), /dev-conventions\.local\.json/)
})
```

(`test/helpers.mts` уже есть из task 2.)

- [ ] **Step 2: Падает** — Run: `node --test plugins/kit/tools/sidecar/test/config.test.mts` → FAIL `Cannot find module '../src/config.mts'`.

- [ ] **Step 3: Реализовать**

```ts
// src/config.mts
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SidecarError } from './common.mts'

export const PROJECT_CONFIG_FILE = join('.claude', 'dev-conventions.json')
export const LOCAL_CONFIG_FILE = join('.claude', 'dev-conventions.local.json')

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

export function deepMerge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(over)) {
    out[key] = isObj(value) && isObj(out[key]) ? deepMerge(out[key] as Record<string, unknown>, value) : value
  }
  return out
}

export interface DevConventions { config: Record<string, unknown>; projectPath: string; localPath: string; localExists: boolean }

function readJson(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {}
  let json: unknown
  try { json = JSON.parse(readFileSync(file, 'utf8')) }
  catch (err) { throw new SidecarError(`${file} is malformed: ${(err as Error).message}`) }
  if (!isObj(json)) throw new SidecarError(`${file} must contain a JSON object`)
  return json
}

export function loadDevConventions(cwd: string): DevConventions {
  const projectPath = join(cwd, PROJECT_CONFIG_FILE)
  const localPath = join(cwd, LOCAL_CONFIG_FILE)
  return {
    config: deepMerge(readJson(projectPath), readJson(localPath)),
    projectPath, localPath, localExists: existsSync(localPath),
  }
}

export function section(conv: DevConventions, key: string): Record<string, unknown> {
  const value = conv.config[key]
  return isObj(value) ? value : {}
}
```

- [ ] **Step 4: Зелено** — Run `node --test plugins/kit/tools/sidecar/test/config.test.mts` → PASS.
- [ ] **Step 5: Коммит** — `git add plugins/kit/tools/sidecar/ && git commit -m "feat(sidecar): Добавил загрузчик dev-conventions с локальным оверрайдом"`

---

### Task 4: Backend-адаптеры (codex / claude / opencode)

**Files:**
- Create: `src/adapters/index.mts`, `src/adapters/codex.mts`, `src/adapters/claude.mts`, `src/adapters/opencode.mts`
- Test: `test/adapters.test.mts`

**Interfaces:**
- Produces (task 5, 6, 7, 8):
  - тип `Backend`, константа `BACKEND_IDS = ['codex','claude','opencode'] as const`, `getBackend(id): Backend`, `backendAvailable(id): boolean`
  - `Backend: { id; bin; runSpec(o): string[]; session(line): string|null; usage(line): UsageCounts|null; finalize(o, capturedSession): FinalizeResult; transient?(text): boolean; authHint(text): string|null; installHint: string; loginHint: string; prepare?(fields, profileName): Record<string, unknown> }`
  - `interface AdapterRun { prompt: string; session: string | null; mode: 'read'|'write'; model: string | null; effort: string; cwd: string; paths: { prompt: string; report: string; stdout: string; settings: string }; extra: Record<string, unknown> }`
  - `interface FinalizeResult { text: string; session: string | null; errorHint?: string }`
  - `interface UsageCounts { calls: number; input: number; cachedInput: number; output: number }`
  - `codex.prepare(fields: Record<string, unknown>): Record<string, unknown>` — валидирует provider-поля, возвращает `{...fields, overrides: string[], modelProvider, codexProfile}`.

- [ ] **Step 1: Золотые тесты argv и парсеров**

`test/adapters.test.mts` — зафиксировать точные argv (обе группы × read/write × fresh/resume) и парсинг из **реальных форматов**, проверенных на живых CLI (спека, addendum):

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getBackend, backendAvailable } from '../src/adapters/index.mts'
import { tmp } from './helpers.mts'

const dir = tmp()
const paths = { prompt: join(dir, 'p.md'), report: join(dir, 'r.md'), stdout: join(dir, 's.jsonl'), settings: join(dir, 'settings.json') }
const run = { prompt: 'PROMPT', session: null, mode: 'read', model: 'm1', effort: 'medium', cwd: '/repo', paths, extra: {} } as const

test('codex: fresh read — exec -C <cwd> -s read-only --json --output-last-message -m/effort', () => {
  assert.deepEqual(getBackend('codex').runSpec({ ...run }), [
    'exec', '-C', '/repo', '-s', 'read-only', '--json', '--output-last-message', paths.report,
    '-m', 'm1', '-c', 'model_reasoning_effort=medium', 'PROMPT'])
})
test('codex: write — workspace-write', () => {
  const argv = getBackend('codex').runSpec({ ...run, mode: 'write' })
  assert.equal(argv[argv.indexOf('-s') + 1], 'workspace-write')
})
test('codex: resume — без -C/-s; overrides первее -m', () => {
  const argv = getBackend('codex').runSpec({ ...run, session: 'u-1', extra: { overrides: ['model_providers.x.base_url="z"'] } })
  assert.deepEqual(argv.slice(0, 6), ['exec', 'resume', 'u-1', '--json', '--output-last-message', paths.report])
  assert.deepEqual(argv.slice(6, 12), ['-c', 'model_providers.x.base_url="z"', '-m', 'm1', '-c', 'model_reasoning_effort=medium'])
})
test('codex prepare: inline provider → overrides с id aidk-<profile>; envKey без значения — ошибка', () => {
  const b = getBackend('codex')
  process.env.SIDECAR_TEST_KEY = 'secret'
  const prepared = b.prepare!({ provider: { baseUrl: 'https://h/v1', envKey: 'SIDECAR_TEST_KEY' } }, 'local')
  const overrides = prepared.overrides as string[]
  assert.ok(overrides.includes('model_providers.aidk-local.base_url="https://h/v1"'))
  assert.ok(overrides.includes('model_providers.aidk-local.env_key="SIDECAR_TEST_KEY"'))
  assert.ok(overrides.includes('model_providers.aidk-local.wire_api="responses"'))
  assert.ok(overrides.includes('model_provider="aidk-local"'))
  delete process.env.SIDECAR_TEST_KEY
  assert.throws(() => b.prepare!({ provider: { baseUrl: 'https://h/v1', envKey: 'SIDECAR_TEST_KEY' } }, 'local'), /SIDECAR_TEST_KEY/)
})
test('claude read: settings-файл фиксирует allow Read/Grep/Glob и deny мутаций; argv с --settings', () => {
  const b = getBackend('claude')
  const argv = b.runSpec({ ...run })
  assert.equal(argv[0], '-p')
  assert.equal(argv[argv.indexOf('--settings') + 1], paths.settings)
  const s = JSON.parse(readFileSync(paths.settings, 'utf8'))
  assert.deepEqual(s.permissions.allow, ['Read', 'Grep', 'Glob'])
  assert.ok(s.permissions.deny.includes('Edit') && s.permissions.deny.includes('Bash'))
  assert.equal(argv.at(-1), 'PROMPT')
  assert.ok(!argv.includes('--resume'))
})
test('claude write+resume: acceptEdits, deny git-мутаций, --model/--resume пробрасываются; session/usage из result', () => {
  const b = getBackend('claude')
  const argv = b.runSpec({ ...run, mode: 'write', session: 'sess-uuid' })
  assert.ok(argv.includes('--resume') && argv[argv.indexOf('--resume') + 1] === 'sess-uuid')
  const s = JSON.parse(readFileSync(paths.settings, 'utf8'))
  assert.equal(s.permissions.defaultMode, 'acceptEdits')
  assert.ok(s.permissions.deny.includes('Bash(git commit:*)') && s.permissions.deny.includes('Bash(git push:*)'))
  assert.equal(b.session('{"type":"result","result":"ok","session_id":"5e23134d-fa19-4711-b4c7-5a3ba5b45865"}'), '5e23134d-fa19-4711-b4c7-5a3ba5b45865')
  assert.deepEqual(b.usage('{"type":"result","usage":{"input_tokens":3,"cache_read_input_tokens":7,"output_tokens":2}}'), { calls: 1, input: 10, cachedInput: 7, output: 2 })
})
test('opencode: run --format json; ses_* id; usage step_finish; write adds --auto', () => {
  const b = getBackend('opencode')
  assert.deepEqual(b.runSpec({ ...run, session: 'ses_x', mode: 'write', model: 'p/m#v' }).slice(0, 8), ['run', '--format', 'json', '--session', 'ses_x', '--model', 'p/m#v', '--auto'])
  assert.equal(b.session('{"type":"step_start","sessionID":"ses_abc","part":{}}'), 'ses_abc')
  assert.equal(b.session('{"type":"text","sessionID":"nope","part":{}}'), null)
  assert.deepEqual(b.usage('{"type":"step_finish","part":{"tokens":{"input":10,"output":2,"cache":{"read":5}}}}'), { calls: 1, input: 15, cachedInput: 5, output: 2 })
})
test('backendAvailable: env-override указывает на несуществующий путь — false', () => {
  process.env.SIDECAR_BIN_CLAUDE = join(dir, 'definitely-missing')
  assert.equal(backendAvailable('claude'), false)
  process.env.SIDECAR_BIN_CLAUDE = process.execPath
  assert.equal(backendAvailable('claude'), true)
  delete process.env.SIDECAR_BIN_CLAUDE
})
```

Финализацию claude/opencode тестировать записью `paths.stdout` (fake jsonl/результат) и проверять содержимое `paths.report` после `finalize`.

- [ ] **Step 2: Падает** — Run: `node --test plugins/kit/tools/sidecar/test/adapters.test.mts` → FAIL (`Cannot find module`).
- [ ] **Step 3: Реализовать адаптеры**

`src/adapters/index.mts`:

```ts
// src/adapters/index.mts
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { codex } from './codex.mts'
import { claude } from './claude.mts'
import { opencode } from './opencode.mts'

export const BACKEND_IDS = ['codex', 'claude', 'opencode'] as const
export type BackendId = (typeof BACKEND_IDS)[number]

export interface AdapterPaths { prompt: string; report: string; stdout: string; settings: string }
export interface AdapterRun { prompt: string; session: string | null; mode: 'read' | 'write'; model: string | null; effort: string; cwd: string; paths: AdapterPaths; extra: Record<string, unknown> }
export interface UsageCounts { calls: number; input: number; cachedInput: number; output: number }
export interface FinalizeResult { text: string; session: string | null }

export interface Backend {
  id: BackendId
  bin: string
  installHint: string
  loginHint: string
  runSpec(o: AdapterRun): string[]
  session(line: string): string | null
  usage(line: string): UsageCounts | null
  finalize(o: AdapterRun, capturedSession: string | null): FinalizeResult
  transient?(text: string): boolean
  authHint(text: string): string | null
  /** codex-only: provider/contextWindow/modelProvider/codexProfile → overrides[], валидация envKey; возвращает {...fields, overrides, modelProvider, codexProfile} */
  prepare?(fields: Record<string, unknown>, profileName: string): Record<string, unknown>
}

const byId: Record<BackendId, Backend> = { codex, claude, opencode }
export const getBackend = (id: BackendId): Backend => byId[id]

export function binPath(id: BackendId): string | null {
  const b = getBackend(id)
  const override = process.env[`SIDECAR_BIN_${id.toUpperCase()}`]
  if (override !== undefined) return existsSync(override) ? override : null
  const found = spawnSync('/bin/sh', ['-c', `command -v ${b.bin}`], { encoding: 'utf8' })
  const path = found.status === 0 ? found.stdout.trim() : ''
  return path && existsSync(path) ? path : null
}
export const backendAvailable = (id: BackendId): boolean => binPath(id) !== null
```

`codex.mts` — argv как в тестах; `prepare(fields, profileName)` = перенос блока `-c model_providers.*`/`contextWindow`/`codexProfile`/`envHeaders` из `profiles.mjs:105–142` (функции `tomlInlineTable`, `isStringMap`, проверки envKey — дословно, сообщения об ошибках сохранить, id провайдера `prov.id ?? aidk-${profileName}`); `session` — перенос `extractSessionId` (UUID-candidates); `usage` — `turn.completed`; `finalize` — прочитать `paths.report`, нет → `SidecarError('codex did not write report to …')`; `transient` — дословно `TRANSIENT_STREAM_RE`; `authHint` — `/login|unauthorized|401|api key/i → 'run \`codex login\`'`; `installHint = 'npm install -g @openai/codex'`; `loginHint = 'codex login'`.

`claude.mts`:

```ts
const WRITE_DENY = ['Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git push:*)', 'Bash(git checkout:*)', 'Bash(git switch:*)', 'Bash(git reset:*)', 'Bash(git restore:*)', 'Bash(git rebase:*)', 'Bash(git clean:*)', 'Bash(git merge:*)', 'Bash(git stash:*)']
runSpec(o): записать o.paths.settings:
  read:  { permissions: { defaultMode: 'default', allow: ['Read','Grep','Glob'], deny: ['Edit','Write','NotebookEdit','Bash','WebFetch','WebSearch'] } }
  write: { permissions: { defaultMode: 'acceptEdits', allow: ['Bash'], deny: WRITE_DENY } }
  argv: ['-p','--output-format','json','--settings',o.paths.settings, ...(o.model?['--model',o.model]:[]), ...(o.session?['--resume',o.session]:[]), o.prompt]
session(line): парс → obj.type==='result' ? obj.session_id : null
usage(line): парс → result.usage → {calls:1, input: usage.input_tokens + usage.cache_read_input_tokens, cachedInput: usage.cache_read_input_tokens, output: usage.output_tokens}
finalize(o): JSON прочитает весь stdout-лог (один объект, возможно pretty); is_error → throw SidecarError(`claude sidecar failed: ${result slice 400} (terminal_reason…)`); иначе text=result, session=session_id, записать paths.report
authHint: /usage_limit|rate limit|weekly limit/i → 'Claude usage limit — дождись сброса или смени модель (sidecar.profiles)'; /401|invalid api key|unauthorized/i → 'открыть `claude` и пройти логин'
transient: /overloaded|529/i
installHint: 'установи Claude Code CLI'; loginHint: 'запусти `claude` и залогинься'
```

`opencode.mts`:

```ts
runSpec: ['run','--format','json', ...(o.session?['--session',o.session]:[]), ...(o.model?['--model',o.model]:[]), ...(o.mode==='write'?['--auto']:[]), o.prompt]
// read-mode = без --auto: в неинтерактиве права на запись не подтвердить => фактически read-only
session(line): obj.sessionID если /^ses_[A-Za-z0-9]+$/
usage(line): type==='step_finish' → part.tokens → {calls:1, input: t.input + (t.cache?.read ?? 0), cachedInput: t.cache?.read ?? 0, output: t.output}
finalize: последний event type==='text' → part.text; event type==='error' или нет текста → throw SidecarError('opencode run не вернул текст ответа')
authHint: /auth|unauthorized|not logged in|invalid/i → 'opencode auth login'
installHint: 'установи OpenCode (https://opencode.ai)'; loginHint: 'opencode auth login'
```

- [ ] **Step 4: Зелено** — PASS всех golden-тестов; в `index.mts` `backendAvailable` покрыть одним случаем (SIDECAR_BIN_CODEX=tmp node-скрипт → true; несуществующий bin → false).
- [ ] **Step 5: Коммит** — `git commit -am "feat(sidecar): Добавил backend-адаптеры codex/claude/opencode с золотыми argv"`

---

### Task 5: Runner — spawn, дедлайн, lock-безопасность, классификация ошибок

**Files:**
- Create: `src/runner.mts`
- Test: `test/runner.test.mts`

**Interfaces:**
- Consumes: `Backend`/`AdapterRun` (task 4), `SidecarError`, `headSha`.
- Produces: `runBackend(o: { backendId, cwd, timeoutMs, session, mode, model, effort, extra, paths, prompt, jobId?, usageFile?, iteration? }): Promise<{ reportPath: string; session: string | null; text: string }>` — ошибки только `SidecarError` с классифицированным `hint`; при таймауте/нестилевом выходе `err.capturedSessionId` заполнен.

- [ ] **Step 1: Падающий тест с fake-CLI**

Тест пишет в tmp исполняемые скрипты-двойники (`#!/usr/bin/env node` чип) и подсовывает их через `SIDECAR_BIN_CODEX` и т.п.:

```ts
const base = { cwd: dir, timeoutMs: 60_000, session: null, mode: 'read' as const, model: null, effort: 'medium', extra: {}, paths, prompt: 'x' }
const fake = (name: string, body: string) => {
  const file = join(dir, name)
  writeFileSync(file, `#!/usr/bin/env node\nimport { writeFileSync } from 'node:fs'\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}
test('codex-фейк: сессия из thread.started, report пишет CLI, usage пишется в jsonl', async () => {
  const report = join(dir, 'rep.md')
  const b = fake('codex', `
    const a = process.argv.slice(2)
    console.log(JSON.stringify({type:'thread.started', thread_id:'11111111-1111-1111-1111-111111111111'}))
    console.log(JSON.stringify({type:'turn.completed', usage:{input_tokens:10,cached_input_tokens:4,output_tokens:2}}))
    writeFileSync(a[a.indexOf('--output-last-message')+1], 'VERDICT: NO_MAJOR_ISSUES')
  `)
  process.env.SIDECAR_BIN_CODEX = b
  const out = await runBackend({ ...base, backendId: 'codex', jobId: 'j1', usageFile: join(dir, 'token-usage.jsonl') })
  assert.equal(out.session, '11111111-1111-1111-1111-111111111111')
  assert.match(readFileSync(join(dir, 'token-usage.jsonl'), 'utf8'), /"calls":1,"input":10/)
})
test('нет бина — ошибка сразу, без spawn, с hint установки', async () => {
  process.env.SIDECAR_BIN_CLAUDE = join(dir, 'nope')
  await assert.rejects(runBackend({ ...base, backendId: 'claude' }), (e: SidecarError) => (e.hint ?? '').includes('Claude Code'))
})
test('timeout — exitCode 124 с захваченной сессией', async () => {
  process.env.SIDECAR_BIN_OPENCODE = fake('opencode', `console.log(JSON.stringify({type:'step_start',sessionID:'ses_slow'}))\nsetTimeout(()=>{}, 5000)`)
  await assert.rejects(runBackend({ ...base, backendId: 'opencode', timeoutMs: 300 }), (e: SidecarError) => e.exitCode === 124 && e.capturedSessionId === 'ses_slow')
})
test('ненулевой выход claude с is_error → hint лимита из authHint', async () => {
  process.env.SIDECAR_BIN_CLAUDE = fake('claude', `console.log(JSON.stringify({type:'result',is_error:true,terminal_reason:'api_error',result:"You've hit your weekly limit",session_id:'11111111-1111-1111-1111-111111111111',api_error_status:429}))\nprocess.exit(1)`)
  await assert.rejects(runBackend({ ...base, backendId: 'claude' }), (e: SidecarError) => (e.hint ?? '').includes('usage limit'))
})
```

- [ ] **Step 2: Падает** — `Cannot find module '../src/runner.mts'`.
- [ ] **Step 3: Реализовать** — обобщённый `runCheckpoint/runCodex` (тело из `codex-implement.mjs:305–394` / `doc-review.mjs:384–490`): до spawn `const bin = binPath(backendId)`, `null` → `SidecarError('sidecar agent «id»: бинарь не найден', { hint: backend.installHint })`; далее readline-лог в `paths.stdout` (файл предварительно удалить), `session ??= backend.session(line)`, накопление `usage`, stderr — в консоль и хвост 4000; SIGTERM→5s→SIGKILL; после выхода `backend.finalize`; usageFile append (`{id: jobId, backend, model, session, iteration, ...counts, uncachedInput}` — форма сегодняшнего token-usage.jsonl плюс `backend`); классификация: exit≠0 → общий текст `exited with code N (check …)` + `hint = backend.authHint(tail) ?? backend.loginHint`; таймаут — сообщение `` `sidecar «${id}» timed out after Xs (override with --timeout=<minutes>)` `` exitCode 124, на любом падающем пути `err.capturedSessionId`.
- [ ] **Step 4: Зелено** — PASS.
- [ ] **Step 5: Коммит** — `"feat(sidecar): Добавил runner с дедлайном и классификацией ошибок бэкендов"`

---

### Task 6: Резолвер профилей: `sidecar`-блок, needs_choice, `--save`

**Files:**
- Create: `src/profiles.mts`
- Test: `test/profiles.test.mts`

**Interfaces:**
- Consumes: `loadDevConventions` (3), `getBackend`/`backendAvailable` (4).
- Produces:

```ts
export type Role = 'review' | 'implement'
export interface ResolvedProfile { profile: string; agent: BackendId; model: string | null; effort: string; timeoutMin: number | null; maxCheckpoints: number | null; extra: Record<string, unknown> }
export interface Candidate { profile: string; agent: BackendId; model: string | null; note: string }
export type Resolution = { needsChoice: true; candidates: Candidate[]; hint?: string } | { needsChoice: false; profile: ResolvedProfile }
export function resolveProfile(o: { cwd: string; role: Role; flags: Record<string, string | boolean> }): Resolution
export function saveChoice(o: { cwd: string; scope: 'project' | 'local'; role: Role; name: string }): string // возвращает путь файла
```

- [ ] **Step 1: Падающий тест** (ключевые цепочки спеки §1.2–1.3):

```ts
test('пустой конфиг — needs_choice с доступными кандидатами', () => {
  const r = resolveProfile({ cwd: setup(''), role: 'review', flags: {} })
  assert.equal(r.needsChoice, true)
  assert.ok(r.candidates.some((c) => c.agent === 'codex'))
})
test('legacy codex-блок в needs_choice даёт hint миграции и не используется', () => {
  const r = resolveProfile({ cwd: setup('{"codex":{"profile":"x"}}'), role: 'review', flags: {} })
  assert.equal(r.needsChoice, true); assert.match(r.hint!, /sidecar/)
})
test('цепочка: флаги > role > глобальный sidecar.profile', () => { /* три setup'а, ассерты profile/model/effort/timeoutMin */ })
test('placeholder YOUR- не предлагается; envKey не выставлен — кандидат виден, но start упадёт (проверка в prepare)', …)
test('role.agent без profile даёт встроенный агент с его дефолтами', () => {
  const r = resolveProfile({ cwd: setup('{"sidecar":{"review":{"agent":"opencode"}}}'), role: 'review', flags: {} })
  assert.equal(r.needsChoice, false); assert.equal(r.profile.agent, 'opencode'); assert.equal(r.profile.model, null)
})
test('role-тuning не протекает в чужой профиль (--profile другой, чем role.profile)', …)
test('неизвестный профиль — ошибка со списком известных', …)
test('saveChoice local: создаёт .local с минимальным ключом, проект не тронут', () => {
  const cwd = setup('{"ticketPrefix":"T"}')
  const file = saveChoice({ cwd, scope: 'local', role: 'review', name: 'claude' })
  assert.equal(file, join(cwd, '.claude/dev-conventions.local.json'))
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { sidecar: { review: { profile: 'claude' } } })
})
test('saveChoice project: дописывает в существующий файл, поверх не перетирает структуру', …)
```

Для availability-тестов — `SIDECAR_BIN_CLAUEDE…` env-переопределения на `process.execPath` (бинарь «есть»).

- [ ] **Step 2: Падает.**
- [ ] **Step 3: Реализовать** (полный код):

```ts
// src/profiles.mts
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { deepMerge, loadDevConventions, LOCAL_CONFIG_FILE, PROJECT_CONFIG_FILE, section } from './config.mts'
import { fail, SidecarError } from './common.mts'
import { BACKEND_IDS, backendAvailable, getBackend, type BackendId } from './adapters/index.mts'

export type Role = 'review' | 'implement'
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)
const PLACEHOLDER_RE = /YOUR-/

const BUILTIN: Record<BackendId, Record<string, unknown>> = { codex: { agent: 'codex' }, claude: { agent: 'claude' }, opencode: { agent: 'opencode' } }
const ROLE_DEFAULTS: Record<Role, { model: string | null; effort: string }> = {
  review: { model: 'gpt-5.6-luna', effort: 'medium' },
  implement: { model: 'gpt-6.1-sol', effort: 'medium' },
}

export interface Candidate { profile: string; agent: BackendId; model: string | null; note: string }
export interface ResolvedProfile { profile: string; agent: BackendId; model: string | null; effort: string; timeoutMin: number | null; maxCheckpoints: number | null; extra: Record<string, unknown> }
export type Resolution = ({ needsChoice: true; candidates: Candidate[]; hint?: string } | { needsChoice: false; profile: ResolvedProfile })

const hasPlaceholder = (fields: Record<string, unknown>) =>
  PLACEHOLDER_RE.test(String(fields.model ?? '')) || PLACEHOLDER_RE.test(String((fields.provider as any)?.baseUrl ?? ''))

export function listCandidates(cwd: string, profiles: Record<string, unknown>): Candidate[] {
  const out: Candidate[] = []
  for (const id of BACKEND_IDS) if (backendAvailable(id)) out.push({ profile: id, agent: id, model: null, note: `built-in ${id}` })
  for (const [name, raw] of Object.entries(profiles)) {
    if (!isObj(raw) || hasPlaceholder(raw)) continue
    const agent = (str(raw.agent) ?? (name === 'codex' ? 'codex' : null)) as BackendId | null
    if (!agent || !BACKEND_IDS.includes(agent) || !backendAvailable(agent)) continue
    const existing = out.find((c) => c.profile === name)
    if (existing) { existing.model = str(raw.model); existing.note = `configured profile ${name}` }
    else out.push({ profile: name, agent, model: str(raw.model), note: `configured profile ${name}` })
  }
  return out
}

export function resolveProfile({ cwd, role, flags }: { cwd: string; role: Role; flags: Record<string, string | boolean> }): Resolution {
  const conv = loadDevConventions(cwd)
  const side = section(conv, 'sidecar')
  const profiles = isObj(side.profiles) ? side.profiles : {}
  const roleCfg = isObj(side[role]) ? (side[role] as Record<string, unknown>) : {}
  const name = str(flags.profile) ?? str(roleCfg.profile) ?? str(side.profile) ?? null
  const backendFlag = str(flags.backend) ?? str(roleCfg.agent) ?? null
  if (name === null && backendFlag === null) {
    const legacy = isObj(conv.config.codex) ? (conv.config.codex as Record<string, unknown>) : {}
    const hint = Object.keys(legacy).length
      ? 'найден legacy-блок "codex": перенесите codex.profile → sidecar.profile, codex.profiles.* → sidecar.profiles.* (добавив agent:"codex"), codex.review/implement → sidecar.review/implement'
      : undefined
    return { needsChoice: true, candidates: listCandidates(cwd, profiles), ...(hint ? { hint } : {}) }
  }
  const effectiveName = name ?? (BACKEND_IDS.includes(backendFlag as BackendId) ? backendFlag : null) ?? ''
  const builtin = (BUILTIN as Record<string, Record<string, unknown> | undefined>)[effectiveName] ?? null
  const custom = isObj(profiles[effectiveName]) ? (profiles[effectiveName] as Record<string, unknown>) : null
  if (!builtin && !custom) fail(`unknown profile "${effectiveName}" (known: ${[...new Set([...BACKEND_IDS, ...Object.keys(profiles)])].join(', ')})`)
  const merged = { ...(builtin ?? {}), ...(custom ?? {}) }
  const agent = ((backendFlag && backendFlag !== effectiveName ? backendFlag : null) ?? str(merged.agent) ?? effectiveName) as BackendId
  if (!BACKEND_IDS.includes(agent)) fail(`profile "${effectiveName}": unknown agent "${agent}" (known: ${BACKEND_IDS.join(', ')})`)
  if (!backendAvailable(agent)) fail(`sidecar agent «${agent}» недоступен`, { hint: getBackend(agent).installHint })

  const roleApplies = effectiveName === (str(roleCfg.profile) ?? str(side.profile) ?? str(roleCfg.agent) ?? null)
  const pick = (key: string): unknown => {
    const f = flags[key]; if (typeof f === 'string' || typeof f === 'number') return f
    if (roleApplies && roleCfg[key] !== undefined) return roleCfg[key]
    return merged[key] ?? null
  }
  if (hasPlaceholder(merged)) fail(`profile "${effectiveName}" is not configured yet: replace the YOUR-… placeholders (model, provider.baseUrl) in sidecar.profiles.${effectiveName} in ${PROJECT_CONFIG_FILE} / ${LOCAL_CONFIG_FILE}`)
  const modelPicked = str(pick('model'))
  //Today's semantics: the built-in `codex` profile always has its role's model; a custom codex profile needs an explicit model or codexProfile.
  if (agent === 'codex' && effectiveName !== 'codex' && !modelPicked && !merged.codexProfile) fail(`profile "${effectiveName}" needs a model: set sidecar.profiles.${effectiveName}.model (or sidecar.${role}.model), pass --model, or use a codexProfile that defines it`)
  const model = modelPicked ?? (agent === 'codex' ? ROLE_DEFAULTS[role].model : null)
  for (const codexOnly of ['provider', 'modelProvider', 'codexProfile', 'contextWindow', 'autoCompactTokenLimit'])
    if (agent !== 'codex' && merged[codexOnly] !== undefined) fail(`profile "${effectiveName}": поле ${codexOnly} поддержано только backend=codex`)
  const extra = getBackend(agent).prepare ? getBackend(agent).prepare!(merged, effectiveName) : {}
  const timeoutRaw = pick('timeoutMin'); const maxRaw = pick('maxCheckpoints')
  return { needsChoice: false, profile: {
    profile: effectiveName, agent, model,
    effort: String(pick('effort') ?? ROLE_DEFAULTS[role].effort),
    timeoutMin: timeoutRaw === null ? null : Number(timeoutRaw),
    maxCheckpoints: maxRaw === null ? null : Number(maxRaw),
    extra: isObj(extra) ? extra : {},
  } }
}

export function saveChoice({ cwd, scope, role, name }: { cwd: string; scope: 'project' | 'local'; role: Role; name: string }): string {
  const file = join(cwd, scope === 'local' ? LOCAL_CONFIG_FILE : PROJECT_CONFIG_FILE)
  let config: Record<string, unknown> = {}
  if (existsSync(file)) {
    try { config = JSON.parse(readFileSync(file, 'utf8')) } catch (err) { fail(`${file} is malformed: ${(err as Error).message}`) }
    if (!isObj(config)) fail(`${file} must contain a JSON object`)
  }
  const side = isObj(config.sidecar) ? config.sidecar : (config.sidecar = {})
  const roleSec = isObj(side[role]) ? (side[role] as Record<string, unknown>) : (side[role] = {})
  roleSec.profile = name
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
  return file
}
```

- [ ] **Step 4: Зелено.** — PASS.
- [ ] **Step 5: Коммит** — `"feat(sidecar): Добавил резолвер sidecar-профилей с needs_choice и --save"`

---

### Task 7: Петля review: порт `doc-review.mjs` + `background.mjs` в тул

**Files:**
- Create: `src/review/prompts.mts`, `src/review/loop.mts`, `src/review/background.mts`, `src/review/cli.mts`
- (старые скрипты скилла `doc-review` пока не трогаем — удаление в task 13)
- Test: `test/review.test.mts`, `test/review-background.test.mts` (порт `skills/doc-review/test/background.test.mjs`)

**Interfaces:**
- Consumes: `common`, `config`, `profiles.resolveProfile/saveChoice`, `adapters.getBackend`, `runner.runBackend`.
- Produces: `export async function runReview(sub: string | undefined, args: string[]): Promise<void>` (подкоманды `status|next|record-iteration|finish|reset|wait|usage|session-usage|background-worker`); stdout-JSON `next` = сегодняшние поля + `agent`.

Инструкция переноса (детерминированная, без правок текстов промптов):
1. `src/review/prompts.mts` ← константы и функции `FINDING_AND_VERDICT`, `buildInitialPrompt`, `buildTestPlanInitialPrompt`, `buildDesignInitialPrompt`, `buildPlanInitialPrompt`, `buildFollowupPrompt` из `doc-review.mjs` — дословно (import `relative` не нужен).
2. `src/review/background.mts` ← `background.mjs` дословно, кроме: `startReview`/`runReviewWorker` — в spawn добавить групповой префикс: `[process.argv[1], 'review', 'background-worker', doc, id]` и `[process.argv[1], 'review', 'next', ...request.argv]`; `request.argv` сохраняется без `--background` (как сегодня).
3. `src/review/loop.mts` ← функции `resolveDocType`, `parseReport`, `parseVerdict`, `countSeverities` (+`SEVERITY_WORDS`/regex-и), `buildFinalSummary`, `extractNitFindings`, команды `cmdStatus/cmdRecordIteration/cmdFinish/cmdReset` — дословно, с заменой: `STATE_ROOT='(.doc-review)'` аргументом `stateDirFor(..., '.doc-review', 'doc_path')`, `ensureGitignore(cwd)` (пишет `.doc-review/` при первой инициализации в git-репо — поведение сохранить), `die→fail`.
4. `cmdNext` — port с заменой codex-специфики. Полный дифф-ориентир (остальное слово в слово):

```ts
// где было: const resolved = state ? null : resolveCodexProfile({...})
// стало (перед mkdir state-директории! needs_choice не создаёт её):
if (!state) {
  const resolution = resolveProfile({ cwd: docInfo.cwd, role: 'review', flags })
  if (resolution.needsChoice) {
    process.stdout.write(JSON.stringify({ needs_choice: true, candidates: resolution.candidates, ...(resolution.hint ? { hint: resolution.hint } : {}) }) + '\n')
    return
  }
  if (flags.save !== undefined) {
    if (flags.save !== 'project' && flags.save !== 'local') fail(`--save must be project|local; got ${flags.save}`)
    saved_path = saveChoice({ cwd: docInfo.cwd, scope: flags.save, role: 'review', name: resolution.profile.profile })
  }
}
const agent = state?.agent ?? resolution!.profile.agent
const backend = getBackend(agent)
```

```ts
// initState: поля model_provider/codex_profile/codex_overrides → adapter_extra: resolution.profile.extra; добавить agent: resolution.profile.agent
// запуск итерации:
result = await runBackend({
  backendId: agent, cwd: docInfo.cwd, timeoutMs, session: state.session_id,
  mode: 'read', model: state.model, effort: state.effort, extra: state.adapter_extra ?? {},
  paths: { prompt: join(stateDir.dir, `iter-${candidateIter}-prompt.md`), report: join(stateDir.dir, `iter-${candidateIter}-report.md`), stdout: join(stateDir.dir, `iter-${candidateIter}-stdout.jsonl`), settings: join(stateDir.dir, `iter-${candidateIter}-claude-settings.json`) },
  prompt: currentPrompt, jobId: process.env.DEV_KIT_DOC_REVIEW_JOB, usageFile: join(stateDir.dir, 'token-usage.jsonl'), iteration: candidateIter,
})
// isTransientStreamError → backend.transient?.(stderrTail + stdoutTail) ?? false
// err.hint уже ставит runner
// финальный stdout `next`: сегодняшние поля + agent + saved_path? (если save был)
```

5. `usage` — сегодняшний `reviewUsage(dir)` + `main` при `--session-log` (doc для `usage` резолвится с `allowMissing: true`, как сегодня); новая подкоманда `session-usage` = только `readSessionUsage({path,since,until})` в JSON (для flow; doc не требует).
6. `src/review/cli.mts`: `export async function runReview(sub, args)` = switch из сегодняшнего entrypoint (`doc-review.mjs:936–998`) один-в-один, с добавлением кейсов `session-usage` и `background-worker` (group-префикс учтён в фоновом spawn).

- [ ] **Step 1: Перенести тесты** — скопировать `skills/doc-review/test/background.test.mjs` → `test/review-background.test.mts` (править: `import` пути `../src/review/background.mts`, worker-argv ассерты с `'review'`).
- [ ] **Step 2: Красные тесты** — Run: `node --test plugins/kit/tools/sidecar/test/review-background.test.mts` → FAIL (нет модулей).
- [ ] **Step 3: Выполнить перенос пп.1–6.**
- [ ] **Step 4: Сквозной тест `next` на fake-CLI** — добавить `test/review.test.mts`: tmp-git репо с `docs/x.md`; `next` → needs_choice (пустой конфиг, state-директории нет); `next --profile=codex --save=local` (подсовывая fake-codex через `SIDECAR_BIN_CODEX`, пишет report с `VERDICT: NO_MAJOR_ISSUES`) → стейт создан, `.local` содержит `{sidecar:{review:{profile:"codex"}}}`, stdout JSON содержит `agent:"codex"`; повторный `next` не перечитывает конфиг (profile из state); кейс «нет verdict дважды» → `auto_retries:2`, `verdict:null`. Run: PASS.
- [ ] **Step 5: Коммит** — `"feat(sidecar): Перенёс петлю review в тул (адаптерный запуск, needs_choice, --save, фон)"`

---

### Task 8: Петля implement: порт `codex-implement.mjs`

**Files:**
- Create: `src/implement/prompts.mts`, `src/implement/loop.mts`, `src/implement/cli.mts`
- Test: `test/implement.test.mts`

**Interfaces:**
- Consumes: task 5/6 модули. Produces: `runImplement(sub, args)` с подкомандами `status|start|resume|finish|reset`; stdout-JSON = сегодняшние поля + `agent`.

Перенос (детерминированный):
1. `src/implement/prompts.mts` ← `buildInitialPrompt`, `RESUME_CONSTRAINTS`, `buildResumePrompt`, `parseCompletion` — дословно.
2. `src/implement/loop.mts` ← `cmdStatus/cmdResume/cmdFinish/cmdReset`, `initState`, `readResultFile`, `resolveTimeoutMs`, `runOneCheckpoint`, `buildFinalSummary` — дословно с заменами: `STATE_ROOT = '.sidecar-implement'` (через `stateDirFor(info, '.sidecar-implement', 'plan_path')`), `resolvePlanPath→resolveTarget(label:'plan')`; в `initState`: `model_provider/codex_profile/codex_overrides → adapter_extra`, добавить `agent`; `buildFinalSummary` — «sidecar-implement summary», строка Profile → `- **Agent/Profile:** ${state.agent}/${state.profile}${state.adapter_extra?.modelProvider ? `, provider=${...}` : ''}`.
3. `runOneCheckpoint` запуск:

```ts
result = await runBackend({
  backendId: state.agent, cwd: state.run_cwd, timeoutMs, session: state.session_id,
  mode: 'write', model: state.model, effort: state.effort, extra: state.adapter_extra ?? {},
  paths: { prompt: join(stateDir.dir, `checkpoint-${n}-prompt.md`), report: join(stateDir.dir, `checkpoint-${n}-message.md`), stdout: join(stateDir.dir, `checkpoint-${n}-stdout.jsonl`), settings: join(stateDir.dir, `checkpoint-${n}-settings.json`) },
  prompt,
})
// message_path в output JSON = paths.report (имя файла checkpoint-N-message.md сохранено — контракт SKILL.md)
```

4. `cmdStart`: как `cmdNext`-паттерн — `resolveProfile({role:'implement'})` на fresh; `needs_choice` JSON + return до создания state; `--save`; `max_checkpoints = flags['max-checkpoints'] ?? profile.maxCheckpoints ?? DEFAULT_MAX_CHECKPOINTS`.
5. `src/implement/cli.mts` — switch сегодняшнего entrypoint без изменений имён подкоманд.

- [ ] **Step 1: Падающий тест** `test/implement.test.mts`: tmp git-репо, план-файл; `start --profile=codex` c fake codex (печатает thread.started + пишет message-файл с `IMPLEMENTATION_HANDOFF: npm install` ) → JSON `handoff:true, handoff_reason:"npm install"`, state `handoff-pending`; `resume` без `--result-file` → ошибка «run is waiting on a handoff…»; `resume --result-file=…` (фейк с `IMPLEMENTATION_COMPLETE`) → `done:true`; `finish --reason=complete` → `{cleaned_up:true, summary}` и директория удалена. Отдельный кейс: пустой конфиг → `start` печатает `needs_choice` и НЕ создаёт state-директорию.
- [ ] **Step 2: FAIL** (`Cannot find module`).
- [ ] **Step 3: Перенос пп.1–5.** — [ ] **Step 4: PASS** — [ ] **Step 5: Коммит** `"feat(sidecar): Перенёс петлю implement в тул (sidecar-state, needs_choice)"`

---

### Task 9: `cli/main.mts` — группы команд и error-конверт

**Files:** Create `cli/main.mts`; Test `test/cli.test.mts`

- [ ] **Step 1: Тест**: запуск `node cli/main.mts` без аргументов → usage-текст exit 0; `review status` на несуществующем doc → stdout `{"ok":false,"error":"doc not found…` + exit 1 + stderr «sidecar: …»; неизвестная группа → exit 1.
- [ ] **Step 2: FAIL.**
- [ ] **Step 3: Код** (полный):

```ts
#!/usr/bin/env node
// sidecar — backend-agnostic runner for the kit's review/implement loops (codex | claude | opencode).
import { runReview } from '../src/review/cli.mts'
import { runImplement } from '../src/implement/cli.mts'
import { SidecarError } from '../src/common.mts'

const [group, sub, ...rest] = process.argv.slice(2)
try {
  if (group === 'review') await runReview(sub, rest)
  else if (group === 'implement') await runImplement(sub, rest)
  else process.stdout.write(usageText() + '\n')
} catch (err) {
  const e = err as SidecarError
  process.stdout.write(JSON.stringify({ ok: false, error: e.message, ...(e.hint ? { hint: e.hint } : {}) }) + '\n')
  process.stderr.write(`sidecar: ${e.message}\n`)
  if (e.hint) process.stderr.write(`hint: ${e.hint}\n`)
  if (process.env.SIDECAR_DEBUG) process.stderr.write(`${e.stack}\n`)
  process.exit(e.exitCode ?? 1)
}
function usageText() { return `Usage:\n  sidecar review     status|next|record-iteration|finish|reset|wait|usage|session-usage <doc-path> […]\n  sidecar implement  status|start|resume|finish|reset <plan-path> […]\n\nSidecar agent (codex|claude|opencode) and its model come from .claude/dev-conventions.json (+ .claude/dev-conventions.local.json overrides):\n  --profile/--backend override sidecar.<role>.profile > sidecar.profile; unconfigured role prints {"needs_choice":true,…} and accepts --profile=X --save=project|local.\nWith no sidecar config at all the effective default is whatever the kit installed (sidecar.profile=codex) — no hidden fallback to the legacy "codex" block.\nState: .doc-review/<doc-slug>/ and .sidecar-implement/<plan-slug>/ in the CWD; git is never touched by this tool except read-only rev-parse.` }
```

(содержательные usage-строки today's `usageText()` двух скриптов перенести в группы: `runReview`/`runImplement` печатают их на `--help`/undefined sub — как сегодня)

- [ ] **Step 4: PASS** (+прогнать весь тул: `node --test 'plugins/kit/tools/sidecar/test/*.test.mts'`)
- [ ] **Step 5: Коммит** `"feat(sidecar): Собрал CLI с группами review/implement и error-конвертом"`

---

### Task 10: Дефолты кита, gitignore локального конфига, тексты установки

**Files:**
- Modify: `defaults/dev-conventions.defaults.json` — заменить всё содержимое:

```json
{
  "sidecar": {
    "profile": "codex",
    "profiles": {
      "codex": { "agent": "codex" },
      "local": {
        "agent": "codex",
        "model": "YOUR-MODEL",
        "provider": { "name": "Local", "baseUrl": "https://YOUR-HOST/v1", "envKey": "LOCAL_LLM_API_KEY", "wireApi": "responses" }
      }
    }
  }
}
```

- Modify: `defaults/install-dev-conventions.sh` — после merge добавить:

```bash
# Personal overrides (incl. secrets) belong in dev-conventions.local.json — keep them out of git.
LOCAL_ENTRY='.claude/dev-conventions.local.json'
GI="$PROJECT_ROOT/.gitignore"
grep -qxF "$LOCAL_ENTRY" "$GI" 2>/dev/null || printf '%s\n' "$LOCAL_ENTRY" >> "$GI"
```

и обновить шапку-комментарий (профили сайдкара, не Codex).
- Modify: `setup.sh` — комментарий/`log` «adding default Codex profiles…» → `adding sidecar defaults to .claude/dev-conventions.json` (логика не меняется: gitignore делает installer).
- Modify: `plugins/kit/skills/update-ai-dev-kit/SKILL.md` — пункты 13/16/66: «the Codex backend profiles `codex` and `local`» → «sidecar defaults (block `sidecar`: profile `codex` + `local`)»; ожидаемые строки вывода инсталлера `added codex` → `added sidecar` и т.п.; упомянуть, что личные значения — в `dev-conventions.local.json` (в git не попадает).
- Modify: `tests/...` — тесты `defaults/merge-dev-conventions.test.cjs` (проверить ассерты путей/ключей `codex` → `sidecar`).

- [ ] **Step 1: Обновить/добавить тест merge** (`node --test defaults/merge-dev-conventions.test.cjs`) с сайдкар-дефолтами (в т.ч. «не перетирает пользовательский sidecar»).
- [ ] **Step 2: FAIL/PASS цикл**, затем прогнать `node --test 'tests/*.test.mjs'` (layout-тесты не должны задеть — имена папок пока старые).
- [ ] **Step 3: Коммит** `"feat(defaults): Перевёл кит-дефолты на блок sidecar и добавил local-оверрайд в gitignore"`

---

### Task 11: jira-тул читает локальные конвенции

**Files:** Modify `plugins/kit/tools/jira/src/config.mts`, `plugins/kit/tools/jira/test/config.test.mts`

- [ ] **Step 1: Тесты red** — в `config.test.mts` добавить: local переопределяет `jira.baseUrl`/`ticketPrefix`; проектного файла нет — работает один local; битый local → `невалидный JSON` c путём local. Сегодняшние ассерты оставить.
- [ ] **Step 2: Реализовать** — в `loadConfig(cwd, readFile)` заменить чтение одного файла на два:

```ts
const CONFIG_FILE = join('.claude', 'dev-conventions.json')
const LOCAL_FILE = join('.claude', 'dev-conventions.local.json')
function readOptional(readFile: (p: string) => string, path: string): Record<string, unknown> | null {
  try { return JSON.parse(readFile(path)) as Record<string, unknown> }
  catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return null
    throw new CliError(`.claude/… — невалидный JSON (${path}).`, EXIT.FAILURE, 'config') // формулировки сохранить по месту
  }
}
// base=project, over=local, deepMerge (мини-копия semantics из sidecar — jira остаётся без кросс-импортов); оба null → прежняя ошибка «Не найден ${CONFIG_FILE}…»
```

Сообщения «Не задан X в .claude/dev-conventions.json» → «…в .claude/dev-conventions.json (или .local)».
- [ ] **Step 3: `node --test 'plugins/kit/tools/jira/test/*.test.mts'`** — PASS.
- [ ] **Step 4: Коммит** `"feat(jira): Научил загрузчик конфига читать dev-conventions.local.json"`

---

### Task 12: flow переключается на sidecar-тул

**Files:**
- Modify: `plugins/kit/tools/flow/src/runners.mts`, `src/review.mts`, `src/stages.mts`, `src/stage-work.mts`, `cli/run.mts`
- Test: обновить `test/agent-next.test.mts`, `test/next.test.mts`, стабы `test/runners-support.mts`, `test/review-*.test.mts`, `test/submit*.test.mts`, `test/wait.test.mts`, `test/full-flow.test.mts` — где встречаются `profile`, `codex-implement`, `doc-review`

Изменения:

```ts
// runners.mts
const SIDECAR = fileURLToPath(new URL('../../sidecar/cli/main.mts', import.meta.url))
function sidecar(cwd: string, args: string[]): string {
  const run = spawnSync(process.execPath, [SIDECAR, ...args], { cwd, encoding: 'utf8' })
  if (run.error || run.status !== 0) throw new ReviewUnavailable((run.error?.message ?? run.stderr.trim()) || `код выхода ${run.status}`)
  return run.stdout
}
export function recordIterationCommand(root: string, draft: string): string {
  return `(cd ${shellArg(root)} && node ${shellArg(SIDECAR)} review record-iteration ${shellArg(draft)} --note='опишите решения по замечаниям')`
}
// ReviewOptions: удалить profile: string; в review.* вызывает ['review', …] без --profile:
//   run: sidecar(cwd, ['review','next', draft, `--type=${type}`, `--max=${max}`, `--focus=${focus}`])
//   start: …,'--background', …, ...(agent?[`--agent=${agent}`]:[])
//   wait: ['review','wait', draft, `--id=${id}`, `--timeout=${timeoutMs/60000}`]; usage: ['review','usage', draft]; sessionUsage新方法:
//   sessionUsage({cwd, sessionLog, since, until}) → JSON.parse(sidecar(cwd, ['review','session-usage', `--session-log=${sessionLog}`, `--since=${since}`, `--until=${until}`]))
//   reset/finish: ['review','reset'|'finish', …]
// parseReviewOutcome: до валидации полей — if (out?.needs_choice) throw new ReviewUnavailable('сайдкар-агент не настроен: задайте sidecar.profile или sidecar.review в .claude/dev-conventions.json (кит-дефолты: defaults/install-dev-conventions.sh)')
// сообщение verdict===null: «…не выдал вердикт… Смените агента/профиль (sidecar.review)»
// review.mts: удалить export reviewProfile и его импорт, `profile: reviewProfile(root)` из options, `import { join }`, `existsSync/readFileSync` где больше не нужны
// stages.mts: IMPLEMENT_METHODS = ['inline','subagent-driven-development','sidecar-implement'] as const
// stage-work.mts:21: `вызовите skill kit:sidecar-implement (${plan})`
// interface Runners.review: добавить sessionUsage?(options: { cwd: string; sessionLog: string; since?: string; until?: string }): { main?: unknown } | null
//   реализация: JSON.parse(sidecar(cwd, ['review','session-usage', `--session-log=${sessionLog}`, ...(since?[`--since=${since}`]:[]), ...(until?[`--until=${until}`]:[])]))
// cli/run.mts: удалить import readSessionUsage; case 'usage' становится:
//   const usage = (io.runners ?? defaultRunners).review.usage
//   const sessionUsage = (io.runners ?? defaultRunners).review.sessionUsage
//   …entries без изменений…
//   const main = args.sessionLog ? sessionUsage?.({ cwd: root, sessionLog: args.sessionLog, since: args.since, until: args.until })?.main ?? null : null
//   return { result: 'ok', task: loaded.state.id, usage: Object.fromEntries(entries), main }
```

Тесты: в `agent-next.test.mts`/`next.test.mts` заменить ожидаемое `'codex-implement'`→`'sidecar-implement'` (options-массивы, method-ассерты, default method); `review-focus.test.mts` — убрать генерацию профиля; стабы `runners-support.mts` — сигнатура ReviewOptions без `profile`, добавить `sessionUsage`; прогнать и починить ассерты `recordIterationCommand`/текстов в submit/wait/history-тестах по сообщениям `node --test`.

- [ ] **Step 1: Обновить flow-тесты (ожидаемые красные).** Run: `node --test 'plugins/kit/tools/flow/test/*.test.mts'` → FAIL на именах/сигнатурах (значения по свежим сообщениям трогать аккуратно).
- [ ] **Step 2: Правки пп. выше.** — [ ] **Step 3: `node --test 'plugins/kit/tools/flow/test/*.test.mts'`** → PASS.
- [ ] **Step 4: Коммит** `"refactor(flow): Перевёл фоновое ревью и метод имплементации на sidecar-тул"`

---

### Task 13: `kit:doc-review` — тонкий SKILL.md, удаление скриптов скилла

**Files:**
- Modify: `plugins/kit/skills/doc-review/SKILL.md` (переписать секции ниже; незадеятые секции — сохранить, выполнив замены по таблице)
- Delete: `plugins/kit/skills/doc-review/scripts/` (весь), `plugins/kit/skills/doc-review/test/`

Таблицаliteral-замен по сохраняемым секциям:

| было | стало |
|---|---|
| `Codex` (как исполнитель) | `сайдкар-агент` |
| ``${CLAUDE_PLUGIN_ROOT}/skills/doc-review/scripts/doc-review.mjs`` | `<Base directory for this skill>/../../tools/sidecar/cli/main.mts` |
| `codex exec timed out` в цитатах | `sidecar «agent» timed out` |
| `run codex login or /codex:setup` | `выполни hint из ответа тула` (тул сам даёт хинт) |

Новые/переписанные секции:

1. **Frontmatter description** — заменить «Automated Codex review loop» на «Automated sidecar review loop (backend agent from dev-conventions: codex | claude | opencode)»; остальной текст сохраняется.
2. **«Личные настройки пользователя»** — пункт про путь: «скрипт по `<path>/../../tools/sidecar/cli/main.mts`» (без `${CLAUDE_PLUGIN_ROOT}`, без `find`); пункт «Путь к sidecar-скрипту» обновить также указанием в кавычках для allowlist.
3. **Sidecar CLI** — таблица:

```
node "<skill-base-dir>/../../tools/sidecar/cli/main.mts" review status            <doc-path>
… next              <doc-path> [--type=…] [--max=N] [--timeout=<minutes>] [--profile=<name>] [--backend=codex|claude|opencode] [--save=project|local] [--effort=…] [--model=…] [--focus=…] [--background] [--agent=<host>]
… record-iteration / finish / reset / wait / usage — те же имена и флаги
```

`next` печатает сегодняшний JSON + `agent`; при незаданном конфиге — `{"needs_choice":true,"candidates":[…]}` (exit 0).
4. **секция «Profiles» → «Выбор сайдкар-агента»** (заменяет обе Profiles-секции doc-review): цепочка/правила из спеки §1; явные правила хоста: никогда не спрашивать, если конфиг что-то разрешил; при `needs_choice` — `AskUserQuestion` по `candidates` (описание = agent + model одной строкой; без envKey-значений) + вопрос «сохранить: проект / local / не сохранять», затем перезапуск с `--profile=… --save=…`; workflow-прогоны (`flow submit`) `needs_choice` не переспрашивают — это ошибка конфигурации, чинится конфигом.
5. **Шаги цикла**: в 2a путь вызова → тул, плюс разграничить Monitor-абзац: «`iter-N-stdout.jsonl` содержит события выбранного бэкенда; jq-фильтр ниже — для codex-формата; для других бэкендов Monitor опционален» (сам фильтр сохранить как пример).
6. **Troubleshooting** — удалить целиком. **Stop conditions / Important constraints / Git discipline / Review lens** — сохранить со стандартной заменой Codex→сайдкар-агент; constraint «Codex never edits the doc» → «Сайдкар-агент запускается в read-only режиме адаптером (для codex — `-s read-only`; для claude — settings-deny; opencode — без `--auto`)»; упоминание «run `codex login`» → «выполни hint из stderr тула».

- [ ] **Step 1: Переписать SKILL.md** (полные тексты секций — выше; объём unchanged-прозы сохранить).
- [ ] **Step 2: `git rm -r plugins/kit/skills/doc-review/scripts plugins/kit/skills/doc-review/test`.**
- [ ] **Step 3: Sanity** — `grep -n 'codex exec\|doc-review.mjs\|Troubleshooting' plugins/kit/skills/doc-review/SKILL.md` → пусто; `node --test 'tests/layout.test.mjs'` PASS.
- [ ] **Step 4: Коммит** `"docs(doc-review): Переписал скилл на sidecar-тул; убрал скрипты и troubleshooting"`

---

### Task 14: `codex-implement` → `sidecar-implement` + SKILL.md без механики

**Files:**
- Rename: `plugins/kit/skills/codex-implement/` → `plugins/kit/skills/sidecar-implement/`; удалить `scripts/`
- Rewrite: `plugins/kit/skills/sidecar-implement/SKILL.md`

Правила переписывания: те же literal-замены (Codex→сайдкар-агент; скрипт `codex-implement.mjs` → `tools/sidecar/cli/main.mts implement …`; `.codex-implement/` → `.sidecar-implement/`), плюс:
- frontmatter `name: sidecar-implement`; description: «Delegates implementation … to a single long-running sidecar agent session (backend from dev-conventions: codex | claude | opencode; workspace-write-equivalent permissions, never git) … Invoke as `/sidecar-implement <plan-path>`»; фразу «FOR CLAUDE CODE ONLY» сохранить (это про хоста).
- Секция «Profiles» → как в doc-review п.4 (роль `implement`; `--max-checkpoints`, `handoff`-цикл без изменений контракта; sentinel-термины `IMPLEMENTATION_HANDOFF/BLOCKED/COMPLETE` дословно).
- Все ссылки на codex-specific флаги (`-s workspace-write`, `--dangerously-bypass…`, `codex login`) — заменить описанием «режим и ограничения задаёт backend-адаптер; ошибки — с hint, выполняй hint»; раздел «Troubleshooting» и абзац «Checking your server» удалить (содержимое живёт в хинтах `adapters/codex.mts` + спеке); constraints про git/план-файл/`finish` последним — слово в слово.
- Invocation-флаги: `--profile`, `--backend`, `--status`, `--reset` + `--save` (нужен при needs_choice, так что добавить строку «флаг `--save=project|local` — вместе с `--profile` при выборе из needs_choice, иначе хост сам правит конфиг»).

- [ ] **Step 1: git mv + rm scripts.**
- [ ] **Step 2: Переписать SKILL.md** по правилам выше.
- [ ] **Step 3: Sanity** — `grep -in 'codex exec\|Troubleshooting\|\.codex-implement' plugins/kit/skills/sidecar-implement/SKILL.md` → пусто; layout-тест PASS (`name` = папка).
- [ ] **Step 4: Коммит** `"feat(skills): Переименовал codex-implement в sidecar-implement и переписал на sidecar-тул"`

---

### Task 15: Правила, README/CLAUDE, реестр

**Files & правки:**
- `rules/orchestrator.md` §Project config: «read `.claude/dev-conventions.json` once» → «read `.claude/dev-conventions.json` and `.claude/dev-conventions.local.json` if present (personal overrides; local wins per key recursively; never commit it)». В перечне keys: `codex` → `sidecar` (блок `sidecar`: `profile`/`profiles`/ролевые секции `implement`/`review` — бэкенд и модель сайдкара; «The skills have defaults… do not ask» — оставить).
- `rules/base/workflow-dependencies.md:18–19`:

```md
| The CLI of the configured sidecar agent (`codex` | `claude` | `opencode`) — used by `doc-review` and `sidecar-implement` | only the selected agent must be installed: `codex` — `npm install -g @openai/codex` + `codex login`; `claude` — Claude Code + login; `opencode` — OpenCode + `opencode auth login`. For the `local` profile also replace its `YOUR-…` placeholders in `.claude/dev-conventions.json` (or `.local`) and export `LOCAL_LLM_API_KEY` |
| `doc-review` or another kit-owned skill (`sidecar-implement`, …) — also missing sidecar defaults in `.claude/dev-conventions.json` | skill: below; defaults: `bash .claude/ai-dev-kit/defaults/install-dev-conventions.sh` |
```

- `rules/skills/writing-plans.md:40` / `writing-test-plans.md:75`: «Codex review» → «sidecar review», `--profile=<P>` убрать (тул резолвит сам; profile-цепочка в тексте правила не нужна), «profile from dev-conventions.json» → «agent из `sidecar`-блока dev-conventions»; `If doc-review or the codex CLI is unavailable` → `… or the selected sidecar CLI`.
- `README.md:17` — строка таблицы `plugins/kit/skills/codex-implement` → `sidecar-implement` («делегирование реализации plans настроенному сайдкару (claude/codex/opencode)»); `:65` — описание дефолтов: блок `sidecar`, плюс `dev-conventions.local.json` (в gitignore).
- `CLAUDE.md:24` — в скобках `codex` для `codex-implement`/`doc-review` → `sidecar` (backend agent + локальный оверрайд); в абзаце `plugins/kit/tools/` добавить `sidecar/` (общий сайдкар-тул review/implement, без зависимостей).
- `registry/components.json`: запись skill `codex-implement` → `sidecar-implement` (source `./plugins/kit/skills/sidecar-implement`); добавить в группу tools: `{"id": "tool:sidecar", "kind": "tool", "source": "./plugins/kit/tools/sidecar"}`; `registry/README.md` — счётчик компонентов 31 → 32 и фразы про составы, если перечисляют тулы.
- `.claude-plugin/marketplace.json:11` и `plugins/kit/.claude-plugin/plugin.json:3` — в description-строках `codex-implement` → `sidecar-implement`.
- `plugins/kit/skills/roadmap/references/executing-checkpoints.md:5` — `codex-implement` → `sidecar-implement`.
- `plugins/kit/skills/splitting-pr/…` — проверить (`grep -l codex plugins/kit/skills/splitting-pr -r`), при нахождении заменить.

- [ ] **Step 1: Правки.**
- [ ] **Step 2: Контроль дрейфа имён** — `grep -rn 'codex-implement' --include='*.md' --include='*.mts' --include='*.mjs' --include='*.json' --include='*.sh' . | grep -v docs/kit-usability | grep -v tmp` → пусто (исторические roadmap-упоминания в доках чекпоинтов допустимы и не правятся).
- [ ] **Step 3: Коммит** `"docs(kit): Перевёл правила, README и реестр на sidecar-терминологию"`

---

### Task 16: Layout-тесты, полный прогон, закрытие шага

**Files:** Modify `tests/layout.test.mjs`

- [ ] **Step 1: Добавить тесты (red→green cycle обычный):**

```js
test('L8: сайдкар-тул на месте, у скиллов нет своих скриптов, codex-implement не осталось', () => {
  assert.ok(existsSync(join(ROOT, 'plugins/kit/tools/sidecar/cli/main.mts')))
  assert.equal(existsSync(join(ROOT, 'plugins/kit/skills/codex-implement')), false)
  for (const s of ['doc-review', 'sidecar-implement']) assert.equal(existsSync(join(ROOT, 'plugins/kit/skills', s, 'scripts')), false)
  const registry = readJson('registry/components.json')
  const ids = new Set(registry.components.map((c) => c.id))
  assert.ok(ids.has('sidecar-implement') && ids.has('tool:sidecar') && !ids.has('codex-implement'))
})
```

- [ ] **Step 2: Полный набор тестов репозитория:**

```bash
node --test 'tests/*.test.mjs' 'mods/*.test.mjs' 'rules/hooks/*.test.mjs' 'defaults/merge-dev-conventions.test.cjs'
node --test 'plugins/kit/tools/flow/test/*.test.mts' 'plugins/kit/tools/sidecar/test/*.test.mts'
claude plugin validate . && claude plugin validate plugins/kit
```
Expected: всё PASS (правки ассертов — только в task-объёме этого плана).

- [ ] **Step 3: Ручная приёмка (по спеке «Ready criteria»):**
  - `node plugins/kit/tools/sidecar/cli/main.mts review next <крошечный.md>` в чистом tmp-git без конфига → `needs_choice` с codex-кандидатом (claude/opencode по факту установленных бинарей), state НЕ создан.
  - Тот же вызов с `--profile=codex --save=local` → `.claude/dev-conventions.local.json` содержит ровно `{sidecar:{review:{profile:'codex'}}}`; `.gitignore` содержит `.claude/dev-conventions.local.json`; итерация прошла на живом codex-бэкенде.
  - Смена `sidecar.review` на `opencode` (одна строка) → следующая свежая петля печатает `agent=opencode` и итерацию делает OpenCode (проверить на маленьком doc; лимиты токенов на живой модели — осознанно).
  - flow: в test-проекте `flow submit` с тест-планом доходит до review-итерации без `--profile` и без needs_choice.
- [ ] **Step 4: Коммит** `"test(sidecar): Зафиксировал состав кита с сайдкар-тулом в layout-тестах"`.
- [ ] **Step 5: План в роадмапе** — `node plugins/kit/tools/roadmap/cli/main.mts mark D2 --roadmap kit-usability --status plan-drafted --plan docs/kit-usability/steps/sidecar-backend-config/2026-12-03-sidecar-backend-config-plan.md` (+ синк specPath уже отмечен; `roadmap validate` → ok; коммит state).
- [ ] **Step 6: Закрытие шага (после влития ветки хостом/PR)** — `roadmap close D2 --roadmap kit-usability`; для D3: после закрытия D2 пометить в `roadmap-state.json` `status:"closed"` c `note:"закрыт тем же чекпоинтом, что D2"` и `[x]` в `## Шаги` → `roadmap validate` PASS → отдельный коммит `"docs(roadmap): Закрыл D3 вместе с D2"`.

---

## Self-Review (заполняется после написания, до gate)

- **Spec coverage:** §1 конфиг — tasks 3,6,10,15,11; §2 тул — tasks 2,4,5,6,7,8,9; §3 скиллы — 13,14; §4 flow/правила/реестр — 12,15; тесты/ready — 16. Out-of-scope пункты не реализуются.
- **Плейсхолдеры:** отсутствуют; port-шаги ссылаются на точные диапазоны функций.
- **Типы:** `ResolvedProfile/Resolution/Candidate` одинаковы в tasks 6,7,8; `runBackend` — одинаковая сигнатура в 5,7,8; `AdapterRun/Backend` — 4 и 7/8; `--agent` хоста vs `--backend` — одинаково во всех SKILL-секциях.
