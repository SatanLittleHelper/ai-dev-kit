# Поиск по Confluence (pages CLI) — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Команда `search` в `pages`-CLI: поиск страниц Confluence по ключевым словам с компактным JSON-ответом + `fetch` по числовому `pageId` (спек: `docs/superpowers/specs/2026-12-21-confluence-search-design.md`).

**Architecture:** Новый модуль `plugins/kit/tools/pages/src/search.mts` по образцу `fetch.mts`: собирает CQL из слов, дергает compat-эндпоинт `/rest/api/content/search` через `net.get`, маппит результаты и отдаёт их через `fit` (8 КБ, числовой `more`). Общие помощники `needsInput`/`json` выносятся из `fetch.mts` в новый `envelope.mts`.

**Tech Stack:** Node 24 (`.mts` без сборки), zero npm-зависимостей, `node:test`.

## Global Constraints

- Node 24 запускает `.mts` напрямую; зависимостей в инструменте не появляется.
- Ответ любой команды — JSON в конверте `result: ok | needs-input | error`, сериализация ≤ `RESPONSE_MAX` (8 КБ); коды выхода: 0 / 1 / 2 (`needs-input` — 2, как сейчас в `run.mts`).
- Тексты для пользователя — на русском; токен не печатается и не сохраняется (маскирование уже делают `net.get` и `run.mts`).
- Только compat REST `/rest/api/content…` (Cloud за `/wiki` и Server/DC), auth — как в `net.mts`; `isSecure` уже проверяет http.
- Тесты: `node --test 'plugins/kit/tools/pages/test/*.test.mts'` из корня репозитория; обязательная проверка PR дополнительно прогоняет `node --test 'tests/*.test.mjs' 'mods/*.test.mjs' 'rules/hooks/*.test.mjs' 'defaults/*.test.cjs'` и `claude plugin validate .`.
- Один коммит на задачу; сообщения в стиле репозитория (`feat(pages): …`, `docs: …`).

---

### Task 1: Общий модуль envelope (рефакторинг без изменения поведения)

**Files:**
- Create: `plugins/kit/tools/pages/src/envelope.mts`
- Modify: `plugins/kit/tools/pages/src/fetch.mts` (строки 23–37 удалить, импорты поправить)
- Test: существующий `plugins/kit/tools/pages/test/fetch.test.mts` (не меняется — должен остаться зелёным)

**Interfaces:**
- Consumes: нет (нижний слой).
- Produces: `envelope.mts` — `interface NeedsInput { result: 'needs-input'; question: string; options?: unknown[] }`, `needsInput(question, options?)`, константы `TOKEN_QUESTION`, `BASE_URL_QUESTION`, функция `json(text): Record<string, any>` (не-JSON → `CliError(kind:'network')`). `fetchPage` сохраняет сигнатуру `fetchPage(rawUrl: string, deps: Deps)`; `Deps` остаётся экспортироваться из `fetch.mts` без изменений.

- [ ] **Step 1: Создать `envelope.mts`**

```ts
import { CliError } from './errors.mts'

export interface NeedsInput {
  result: 'needs-input'
  question: string
  options?: unknown[]
}

export const needsInput = (question: string, options?: unknown[]): NeedsInput => ({ result: 'needs-input', question, ...(options ? { options } : {}) })

// Общие тексты needs-input: вопрос про токен — дословно тот, что был в fetch.mts.
export const TOKEN_QUESTION = 'Задайте CONFLUENCE_TOKEN в окружении терминала (для Confluence Cloud ещё CONFLUENCE_EMAIL); токен не передаётся аргументом.'

export const BASE_URL_QUESTION = 'Задайте pages.confluence.baseUrl в .claude/dev-conventions.json (или .local) и CONFLUENCE_TOKEN в окружении терминала'

export function json(text: string): Record<string, any> {
  try {
    return JSON.parse(text) as Record<string, any>
  } catch {
    throw new CliError('Confluence вернул не JSON: проверьте pages.confluence.baseUrl', 'network')
  }
}
```

- [ ] **Step 2: Перевести `fetch.mts` на envelope**

Удалить из `fetch.mts` локальные `NeedsInput`, `needsInput` и `json` (строки 23–37) и добавить импорт:

```ts
import { TOKEN_QUESTION, json, needsInput, type NeedsInput } from './envelope.mts'
```

Заменить сообщение про токен (строка ~61) на константу:

```ts
    if (!token) return needsInput(TOKEN_QUESTION)
```

Два текста с обрамлением про ссылку (нет baseUrl / origin-mismatch, строки ~52–54) остаются в `fetch.mts` как есть — они ссылочные.

- [ ] **Step 3: Убедиться, что поведение не изменилось**

Run: `node --test 'plugins/kit/tools/pages/test/*.test.mts'`
Expected: все тесты PASS (число то же, что до правки).

- [ ] **Step 4: Коммит**

```bash
git add plugins/kit/tools/pages/src/envelope.mts plugins/kit/tools/pages/src/fetch.mts
git commit -m "refactor(pages): needs-input и парсер JSON уезжают в общий envelope"
```

---

### Task 2: `fetch` по числовому `pageId`

**Files:**
- Modify: `plugins/kit/tools/pages/src/fetch.mts`
- Test: `plugins/kit/tools/pages/test/fetch.test.mts`

**Interfaces:**
- Consumes: `envelope.mts` (`needsInput`, `BASE_URL_QUESTION`, `TOKEN_QUESTION`), `url.mts` (`normalize`, `confluenceId`, `Target`), существующую ветку `pageId` в `fetchPage`.
- Produces: `fetchPage(rawUrl, deps)`, где `rawUrl`, состоящий из одних цифр, — это `pageId`; кэш-id = `confluence-<scheme>-<host>[-<port>]-<pageId>` (тот же, что у ссылки с тем же origin).

- [ ] **Step 1: Написать падающие тесты** (в конец `fetch.test.mts`)

```ts
test('U33: числовой аргумент — pageId, идёт в content-endpoint', async () => {
  const root = project(withBase(BASE))
  const { http, calls } = fakeHttp(() => confluence('<p>Страница по id</p>'))
  const body = await fetchPage('42', deps(root, http)) as { id: string }
  assert.equal(body.id, 'confluence-https-wiki.example.com-42')
  assert.ok(calls.some(call => call.url.includes('/rest/api/content/42?expand=body.storage')))
})

test('U34: кэш-id совпадает у ссылки и у pageId', async () => {
  const byLink = await fetchPage(PAGE, deps(project(withBase(BASE)), fakeHttp(() => confluence('<p>Текст страницы для кэша, достаточно длинный, чтобы без предупреждений.</p>')).http)) as { id: string }
  const byId = await fetchPage('42', deps(project(withBase(BASE)), fakeHttp(() => confluence('<p>Текст страницы для кэша, достаточно длинный, чтобы без предупреждений.</p>')).http)) as { id: string }
  assert.equal(byLink.id, byId.id)
})

test('U35: числовой аргумент без baseUrl — needs-input без «ссылочного» текста', async () => {
  const root = project()
  const { http, calls } = fakeHttp(() => confluence('<p>x</p>'))
  const answer = await fetchPage('42', deps(root, http, {})) as { result: string; question: string }
  assert.equal(answer.result, 'needs-input')
  assert.ok(!answer.question.includes('ссылк'))
  assert.equal(calls.length, 0)
})

test('U36: числовой аргумент без токена — needs-input с текстом fetch', async () => {
  const answer = await fetchPage('42', deps(project(withBase(BASE)), fakeHttp(() => confluence('<p>x</p>')).http, {})) as { result: string; question: string }
  assert.equal(answer.result, 'needs-input')
  assert.ok(answer.question.includes('CONFLUENCE_TOKEN в окружении терминала'))
})

test('U37: нечисловая не-URL строка по-прежнему usage', async () => {
  const answer = await kindOf(fetchPage('не ссылка', deps(project(), fakeHttp(() => confluence('<p>x</p>')).http, {})))
  assert.equal(answer, 'usage')
})
```

Ожидаемое поведение U37 уже реализовано (падает на `new URL`), но фиксация нужна по спеке: регрессия не должна отвалиться при перестановке ветки.

- [ ] **Step 2: Убедиться, что падают**

Run: `node --test plugins/kit/tools/pages/test/fetch.test.mts`
Expected: U33–U36 FAIL (сейчас `'42'` → `CliError «не похоже на адрес»`, kind `usage`); U37 уже PASS — это регрессионный якорь.

- [ ] **Step 3: Реализовать ветку `pageId`**

В `fetch.mts` начало `fetchPage` (строки 39–50) заменить на:

```ts
export async function fetchPage(rawUrl: string, deps: Deps): Promise<Record<string, unknown> | NeedsInput> {
  const numeric = /^\d+$/.test(rawUrl)
  let url: URL | undefined
  if (!numeric) {
    try {
      url = new URL(rawUrl)
    } catch {
      throw new CliError(`«${cut(rawUrl)}» не похоже на адрес`, 'usage', 2)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new CliError('Поддерживаются только адреса http и https', 'usage', 2)
    if (url.username || url.password) throw new CliError('Адреса с логином или паролем не поддерживаются: уберите их из ссылки', 'usage', 2)
  }

  const config = loadConfig(deps.cwd)
  if (numeric && !config.baseUrl) return needsInput(BASE_URL_QUESTION)
  const target: Target = numeric ? { kind: 'confluence', ref: { pageId: rawUrl } } : classify(rawUrl, config.baseUrl)
```

Дальше по файлу: `const n = normalize(rawUrl)` (строка ~66) → `const n = numeric ? normalize(config.baseUrl!) : normalize(rawUrl)`; в блоке `confluence`-ветки `const api = config.baseUrl!...` не меняется; `versionParamIgnored = url.searchParams.has('version') || url.searchParams.has('pageVersion')` (строка ~93) →

```ts
    versionParamIgnored = url !== undefined && (url.searchParams.has('version') || url.searchParams.has('pageVersion'))
```

Импорты: добавить `import type { Target } from './url.mts'` (к существующему импорту из `./url.mts`) и `BASE_URL_QUESTION` в импорт `./envelope.mts`. Остальное (`needs-config`-ветка, auth, isSecure, загрузка страницы) работает для обеих форм без правок.

- [ ] **Step 4: Прогнать тесты**

Run: `node --test 'plugins/kit/tools/pages/test/*.test.mts'`
Expected: все PASS.

- [ ] **Step 5: Коммит**

```bash
git add plugins/kit/tools/pages/src/fetch.mts plugins/kit/tools/pages/test/fetch.test.mts
git commit -m "feat(pages): fetch принимает числовой pageId из результатов поиска"
```

---

### Task 3: Команда `search`

**Files:**
- Create: `plugins/kit/tools/pages/src/search.mts`
- Modify: `plugins/kit/tools/pages/cli/run.mts` (кейс `search` + текст подсказки)
- Test: `plugins/kit/tools/pages/test/search.test.mts` (новый), `plugins/kit/tools/pages/test/e2e.test.mts` (E4)

**Interfaces:**
- Consumes: `fit` (`outline.mts`), `get/isSecure/Auth` (`net.mts`), `loadConfig` (`config.mts`), `CliError/EXIT/cut` (`errors.mts`), `decode` (`dom.mts`), `envelope.mts`, `Deps` (type-only из `fetch.mts`).
- Produces: `buildCql(query: string): string` (бросает `CliError('…', 'usage', 2)`); `searchPages(query: string, deps: Deps): Promise<Record<string, unknown> | NeedsInput>` — ответ `{ result: 'ok', query, items: SearchResultItem[], more: number }`, где `SearchResultItem = { id: string; title?: string; space?: string; url?: string; edited?: string; excerpt?: string }`; CLI-команда `search "<ключевые слова>"`.

- [ ] **Step 1: Написать падающие юнит-тесты** — `plugins/kit/tools/pages/test/search.test.mts`

```ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { CliError } from '../src/errors.mts'
import { fetchPage } from '../src/fetch.mts'
import { buildCql, searchPages } from '../src/search.mts'
import { confluence, fakeHttp } from './fake-http.mts'
import { noGit, project } from './project.mts'

const BASE = 'https://wiki.example.com'
const TOKEN = 'sekret-token'
const withBase = (base: string) => ({ '.claude/dev-conventions.json': JSON.stringify({ pages: { confluence: { baseUrl: base } } }) })
const deps = (root: string, http: ReturnType<typeof fakeHttp>['http'], env: Record<string, string> = { CONFLUENCE_TOKEN: TOKEN }) =>
  ({ cwd: root, env, http, git: noGit, now: () => new Date('2026-12-17T00:00:00Z') })
const kindOf = async (promise: Promise<unknown>) => { try { await promise } catch (error) { return (error as CliError).kind } return 'none' }

const hit = (n: number) => ({
  id: String(n),
  title: `Страница ${n}`,
  space: { key: 'DEV' },
  _links: { base: `${BASE}/wiki`, webui: `/spaces/DEV/pages/${n}/Str` },
  version: { when: '2026-11-02T10:00:00.000Z' },
  excerpt: `<span class="highlight-result-match">oauth</span>&nbsp;&nbsp;токен ${n}`,
})
const searchBody = (results: unknown[]) => ({ text: JSON.stringify({ results }) })

test('S1: CQL из ключевых слов: префикс type=page, экранирование кавычки и слэша', () => {
  assert.equal(buildCql('  oauth   token '), 'type=page AND text~"oauth" AND text~"token"')
  assert.equal(buildCql('a"b\\c'), 'type=page AND text~"a\\"b\\\\c"')
})

test('S2: пустой запрос и девять слов — usage с кодом 2', () => {
  assert.throws(() => buildCql('   '), (error: CliError) => error.kind === 'usage' && error.exit === 2)
  assert.throws(() => buildCql(Array.from({ length: 9 }, (_, index) => `w${index}`).join(' ')), (error: CliError) => error.kind === 'usage' && error.exit === 2)
})

test('S3: 15 hits → 10 записей и more=5; поля мапятся; запрос с cql, limit=20, expand и Bearer', async () => {
  const root = project(withBase(BASE))
  const { http, calls } = fakeHttp(() => searchBody(Array.from({ length: 15 }, (_, index) => hit(index + 1))))
  const body = await searchPages('oauth token', deps(root, http)) as { result: string; query: string; items: Record<string, string>[]; more: number }
  assert.equal(body.result, 'ok')
  assert.equal(body.query, 'oauth token')
  assert.equal(body.items.length, 10)
  assert.equal(body.more, 5)
  assert.deepEqual(body.items[0], {
    id: '1',
    title: 'Страница 1',
    space: 'DEV',
    url: `${BASE}/wiki/spaces/DEV/pages/1/Str`,
    edited: '2026-11-02T10:00:00.000Z',
    excerpt: 'oauth токен 1',
  })
  const requested = new URL(calls[0].url)
  assert.equal(requested.pathname, '/rest/api/content/search')
  assert.equal(requested.searchParams.get('cql'), 'type=page AND text~"oauth" AND text~"token"')
  assert.equal(requested.searchParams.get('limit'), '20')
  assert.equal(requested.searchParams.get('expand'), 'space,version')
  assert.equal(calls[0].headers.Authorization, `Bearer ${TOKEN}`)
})

test('S4: пустая выдача — ok с items=[] и more=0', async () => {
  const body = await searchPages('неттакого', deps(project(withBase(BASE)), fakeHttp(() => searchBody([])).http)) as { result: string; items: unknown[]; more: number }
  assert.equal(body.result, 'ok')
  assert.deepEqual(body.items, [])
  assert.equal(body.more, 0)
})

test('S5: нет baseUrl — needs-input без «ссылочного» обрамления, запросов нет', async () => {
  const { http, calls } = fakeHttp(() => searchBody([]))
  const answer = await searchPages('oauth', deps(project(), http)) as { result: string; question: string }
  assert.equal(answer.result, 'needs-input')
  assert.ok(!answer.question.includes('ссылк'))
  assert.equal(calls.length, 0)
})

test('S6: нет токена — текст needs-input дословно как у fetch', async () => {
  const searched = await searchPages('oauth', deps(project(withBase(BASE)), fakeHttp(() => searchBody([])).http, {})) as { question: string }
  const fetched = await fetchPage(`${BASE}/wiki/spaces/A/pages/42/Title`, deps(project(withBase(BASE)), fakeHttp(() => confluence('<p>Страница</p>')).http, {})) as { question: string }
  assert.equal(searched.question, fetched.question)
})

test('S7: http-baseUrl не localhost — insecure до запроса', async () => {
  const { http, calls } = fakeHttp(() => searchBody([]))
  assert.equal(await kindOf(searchPages('oauth', deps(project(withBase('http://wiki.example.com')), http))), 'insecure')
  assert.equal(calls.length, 0)
})

test('S8: 401/403 — access; не-JSON и сетевой сбой — network', async () => {
  const root = () => project(withBase(BASE))
  for (const status of [401, 403]) assert.equal(await kindOf(searchPages('oauth', deps(root(), fakeHttp(() => ({ status })).http))), 'access')
  assert.equal(await kindOf(searchPages('oauth', deps(root(), fakeHttp(() => ({ text: 'не json' })).http))), 'network')
  assert.equal(await kindOf(searchPages('oauth', deps(root(), fakeHttp(() => new Error('timeout')).http))), 'network')
})

test('S9: запись без полей и null не роняют команду', async () => {
  const { http } = fakeHttp(() => searchBody([{ id: '7' }, null]))
  const body = await searchPages('oauth', deps(project(withBase(BASE)), http)) as { items: Record<string, unknown>[] }
  assert.deepEqual(body.items, [{ id: '7' }, { id: '' }])
})

test('S10: огромные заголовки — ответ ≤ 8 КБ, fit усекает items и растит more', async () => {
  const fat = Array.from({ length: 20 }, (_, index) => ({ ...hit(index + 1), title: 'Т'.repeat(5000) }))
  const body = await searchPages('oauth', deps(project(withBase(BASE)), fakeHttp(() => searchBody(fat)).http)) as { items: unknown[]; more: number }
  assert.ok(Buffer.byteLength(JSON.stringify(body)) <= 8192)
  assert.ok(body.items.length < 10)
  assert.ok(body.more > 10)
})
```

- [ ] **Step 2: Убедиться, что падают**

Run: `node --test plugins/kit/tools/pages/test/search.test.mts`
Expected: модуль не найден / все тесты FAIL.

- [ ] **Step 3: Реализовать `search.mts`**

```ts
import { loadConfig } from './config.mts'
import { decode } from './dom.mts'
import { BASE_URL_QUESTION, TOKEN_QUESTION, json, needsInput, type NeedsInput } from './envelope.mts'
import { CliError, EXIT, cut } from './errors.mts'
import type { Deps } from './fetch.mts'
import { get, isSecure, type Auth } from './net.mts'
import { fit } from './outline.mts'

const WORDS_MAX = 8
const SHOW_ITEMS = 10
const FETCH_LIMIT = 20
const EXCERPT_MAX = 160

export interface SearchResultItem {
  id: string
  title?: string
  space?: string
  url?: string
  edited?: string
  excerpt?: string
}

export function buildCql(query: string): string {
  const words = query.split(/\s+/u).filter(Boolean)
  if (words.length === 0) throw new CliError('Пустой запрос: передайте ключевые слова', 'usage', EXIT.USAGE)
  if (words.length > WORDS_MAX) throw new CliError(`Запрос из ${words.length} слов слишком длинный: оставьте не больше ${WORDS_MAX}`, 'usage', EXIT.USAGE)
  return `type=page AND ${words.map(word => `text~"${word.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(' AND ')}`
}

const cleanExcerpt = (text: string): string => cut(decode(text.replace(/<[^>]*>/g, ' ')).replace(/\s+/gu, ' ').trim(), EXCERPT_MAX)

function mapResult(raw: unknown): SearchResultItem {
  const source = (raw ?? {}) as Record<string, any>
  const links = (source._links ?? {}) as Record<string, any>
  const item: SearchResultItem = { id: String(source.id ?? '') }
  if (typeof source.title === 'string') item.title = cut(source.title)
  if (typeof source.space?.key === 'string') item.space = source.space.key
  if (typeof links.base === 'string' && typeof links.webui === 'string') item.url = `${links.base.replace(/\/+$/, '')}${links.webui}`
  if (typeof source.version?.when === 'string') item.edited = source.version.when
  if (typeof source.excerpt === 'string' && source.excerpt.trim() !== '') item.excerpt = cleanExcerpt(source.excerpt)
  return item
}

export async function searchPages(query: string, deps: Deps): Promise<Record<string, unknown> | NeedsInput> {
  const cql = buildCql(query)
  const config = loadConfig(deps.cwd)
  if (!config.baseUrl) return needsInput(BASE_URL_QUESTION)
  const token = deps.env.CONFLUENCE_TOKEN?.trim()
  if (!token) return needsInput(TOKEN_QUESTION)
  if (!isSecure(new URL(config.baseUrl))) throw new CliError('Токен отправляется только по https (http допустим для localhost)', 'insecure', EXIT.USAGE)
  const auth: Auth = { token, email: deps.env.CONFLUENCE_EMAIL?.trim() || undefined }
  const api = config.baseUrl.replace(/\/+$/, '')
  const searchUrl = `${api}/rest/api/content/search?cql=${encodeURIComponent(cql)}&expand=space,version&limit=${FETCH_LIMIT}`
  const data = json((await get(deps.http, searchUrl, auth)).text)
  const items = Array.isArray(data.results) ? data.results.map(mapResult) : []
  return fit({ result: 'ok', query: query.trim() }, 'items', items, SHOW_ITEMS)
}
```

- [ ] **Step 4: Подключить к CLI** — `cli/run.mts`

Импорт рядом с остальными:

```ts
import { searchPages } from '../src/search.mts'
```

В `switch (command)` после `case 'fetch'`:

```ts
    case 'search': return searchPages(need('ключевые слова запроса'), deps)
```

В default-строке список команд: `Неизвестная команда «…»: search, fetch, read, outline, list, clean`.

- [ ] **Step 5: Прогнать юнитки**

Run: `node --test plugins/kit/tools/pages/test/search.test.mts`
Expected: S1–S10 PASS.

- [ ] **Step 6: E2E через реальный CLI** — добавить в `e2e.test.mts` после E3

```ts
test('E4: search через CLI и fetch по pageId из результатов', async t => {
  const { server, origin, seen } = await serve(url => url.includes('/rest/api/content/search')
    ? { type: 'application/json', body: JSON.stringify({ results: Array.from({ length: 12 }, (_, index) => ({ id: String(100 + index), title: `Страница ${index}`, space: { key: 'DEV' }, _links: { base: origin, webui: `/spaces/DEV/pages/${100 + index}/Str` } })) }) }
    : { type: 'application/json', body: confluenceBody(2) })
  t.after(() => server.close())
  const root = project(config(origin))
  const env = { CONFLUENCE_TOKEN: TOKEN }
  const searched = await pages(root, env, 'search', 'oauth token')
  assert.equal(searched.code, 0)
  const body = JSON.parse(searched.stdout)
  assert.equal(body.items.length, 10)
  assert.equal(body.more, 2)
  assert.equal(seen[0].authorization, `Bearer ${TOKEN}`)
  assert.ok(Buffer.byteLength(JSON.stringify(body)) <= 8192) // лимит fit по сериализованному ответу, без учёта `\n` в stdout
  assert.ok(!searched.stdout.includes(TOKEN))
  const fetched = await pages(root, env, 'fetch', body.items[0].id)
  assert.equal(fetched.code, 0)
  assert.equal(JSON.parse(fetched.stdout).result, 'ok')
  assert.equal((await pages(root, env, 'search')).code, 2)
  assert.match((await pages(root, env, 'zelda')).stdout, /search, fetch, read, outline, list, clean/)
})
```

- [ ] **Step 7: Полный прогон тестов pages**

Run: `node --test 'plugins/kit/tools/pages/test/*.test.mts'`
Expected: все PASS.

- [ ] **Step 8: Коммит**

```bash
git add plugins/kit/tools/pages/src/search.mts plugins/kit/tools/pages/cli/run.mts plugins/kit/tools/pages/test/search.test.mts plugins/kit/tools/pages/test/e2e.test.mts
git commit -m "feat(pages): поиск страниц Confluence по ключевым словам"
```

---

### Task 4: Документация — SKILL.md, маршрутизация, CLAUDE.md

**Files:**
- Modify: `plugins/kit/skills/reading-external-pages/SKILL.md`
- Modify: `rules/orchestrator.md:30`
- Modify: `CLAUDE.md` (строка описания `plugins/kit/tools/pages/`)

**Interfaces:**
- Consumes: фактическое поведение `search`/`fetch <pageId>` из Tasks 2–3.
- Produces: триггеры и инструкции для агентов во всех хостах (скилл и orchestrator доставляются китом).

- [ ] **Step 1: SKILL.md — frontmatter**

`description` заменить на (одной строкой блока `>-`):

```yaml
description: >-
  Use when the user gives a link to a Confluence page or another public web page and asks to read it, find a fact in it, or summarize it — "прочитай страницу", "что написано по ссылке", "найди в Confluence", "read this page" — or asks to find Confluence pages by keywords when there is no link ("найди страницу в Confluence", "search confluence"). Keeps the page body out of the main chat.
```

- [ ] **Step 2: SKILL.md — раздел CLI и «How to read»**

В блок команд — точечные правки: первой строкой **добавить** `search`, у строки `fetch` аргумент `<url>` **заменить** на `<url или pageId>`; остальные четыре строки (`outline`, `read`, `list`, `clean`) не трогать. После фразы про JSON доложить предложение про `search`:

```bash
node <base>/../../tools/pages/cli/main.mts search "<ключевые слова>"
node <base>/../../tools/pages/cli/main.mts fetch <url или pageId>
```

```markdown
`search` answers `query`, `items` (up to 10) and a numeric `more`.
```

В «How to read» перед пунктом 1 вставить пункт:

```markdown
0. Если ссылки нет, а просят «найди страницу в Confluence»: выполни `search "<ключевые слова>"`, покажи пользователю `items` (заголовок и пространство), по его выбору открой страницу `fetch <pageId>` (надёжнее) или `fetch <url>`.
```

- [ ] **Step 3: SKILL.md — таблица «Acting on the answer»**

Перед строкой `ok` (она остаётся как есть) вставить строку:

```markdown
| `ok` from `search` | `items` — показать пользователю (заголовок + пространство). `more > 0` — совпадений больше: предложи уточнить запрос. Пустой `items` — страницы не найдены. Выбранную страницу открой `fetch <pageId>`. |
```

- [ ] **Step 4: `rules/orchestrator.md` — строка маршрутизации (строка 30)**

```markdown
| Read a Confluence page or another web page by a link ("прочитай страницу", "что в этой ссылке") or find Confluence pages by keywords when there is no link ("найди страницу в Confluence", "search confluence") | Invoke `reading-external-pages`; do not read the page through MCP, WebFetch or `curl` into the chat |
```

- [ ] **Step 5: `CLAUDE.md` — описание инструмента `pages`**

Фраза ``CLI of the `reading-external-pages` skill (`fetch`, `read`, `outline`, `list`, `clean`): saves a large Confluence or web page` → `CLI of the `reading-external-pages` skill (`search`, `fetch`, `read`, `outline`, `list`, `clean`): Confluence keyword search with a compact JSON answer; saves a large Confluence or web page` (остальное в строке без изменений).

- [ ] **Step 6: Проверки**

Run: `node --test 'tests/*.test.mjs' 'mods/*.test.mjs' 'rules/hooks/*.test.mjs' 'defaults/*.test.cjs' && node --test 'plugins/kit/tools/pages/test/*.test.mts' && claude plugin validate . && claude plugin validate plugins/kit`
Expected: PASS / `valid`.

- [ ] **Step 7: Коммит**

```bash
git add plugins/kit/skills/reading-external-pages/SKILL.md rules/orchestrator.md CLAUDE.md
git commit -m "docs: скилл и маршрутизация умеют поиск Confluence по ключевым словам"
```

---

## Ручная приёмка (после всех задач)

Проверить `search` один раз в каждой поддерживаемой агентской сессии (правило «каждое решение работает во всех агентах», `CLAUDE.md`): Claude Code, Codex, OpenCode — в проекте с настроенными `pages.confluence.baseUrl` и `CONFLUENCE_TOKEN` попросить «найди в Confluence страницу про …» и убедиться, что агент зовёт `search`, показывает заголовки и открывает выбранное `fetch <pageId>`.
