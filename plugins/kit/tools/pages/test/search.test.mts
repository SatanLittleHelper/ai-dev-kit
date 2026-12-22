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
const deps = (root: string, http: ReturnType<typeof fakeHttp>['http'], env: Record<string, string> = { CONFLUENCE_PERSONAL_TOKEN: TOKEN }) =>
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

test('S11: тело null валидного JSON — ok с items=[] и more=0, без падения', async () => {
  const body = await searchPages('oauth', deps(project(withBase(BASE)), fakeHttp(() => ({ text: 'null' })).http)) as { result: string; items: unknown[]; more: number }
  assert.equal(body.result, 'ok')
  assert.deepEqual(body.items, [])
  assert.equal(body.more, 0)
})

test('S12: длинный запрос — эхо в лимите, ответ ≤ 8 КБ', async () => {
  const longQuery = Array.from({ length: 8 }, (_, index) => `${'w'.repeat(499)}${index}`).join(' ')
  const fat = Array.from({ length: 20 }, (_, index) => ({ ...hit(index + 1), title: 'Т'.repeat(5000) }))
  const body = await searchPages(longQuery, deps(project(withBase(BASE)), fakeHttp(() => searchBody(fat)).http)) as { query: string; items: unknown[] }
  assert.ok(body.query.length <= 201)
  assert.ok(Buffer.byteLength(JSON.stringify(body)) <= 8192)
})
