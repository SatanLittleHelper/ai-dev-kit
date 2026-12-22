import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { CliError } from '../src/errors.mts'
import { fetchPage } from '../src/fetch.mts'
import { readCurrent } from '../src/store.mts'
import { confluence, fakeHttp, html } from './fake-http.mts'
import { noGit, project } from './project.mts'

const BASE = 'https://wiki.example.com'
const TOKEN = 'sekret-token'
const withBase = (base: string) => ({ '.claude/dev-conventions.json': JSON.stringify({ pages: { confluence: { baseUrl: base } } }) })
const deps = (root: string, http: ReturnType<typeof fakeHttp>['http'], env: Record<string, string> = { CONFLUENCE_PERSONAL_TOKEN: TOKEN }) =>
  ({ cwd: root, env, http, git: noGit, now: () => new Date('2026-12-17T00:00:00Z') })
const kindOf = async (promise: Promise<unknown>) => { try { await promise } catch (error) { return (error as CliError).kind } return 'none' }
const PAGE = `${BASE}/wiki/spaces/A/pages/42/Title`

test('U1: fetch укладывается в 8 КБ на огромной странице', async () => {
  const root = project()
  const sections = Array.from({ length: 1000 }, (_, index) => `<h2>${'S'.repeat(400)}${index}</h2><p>текст</p>`).join('')
  const { http } = fakeHttp(() => html(`<main><h1>${'L'.repeat(5000)}</h1>${sections}</main>`))
  const body = await fetchPage('https://example.com/big', deps(root, http)) as Record<string, unknown>
  assert.ok(Buffer.byteLength(JSON.stringify(body)) <= 8192)
  assert.ok((body.outline as { title: string }[]).length <= 80)
  assert.ok((body.outline as { title: string }[]).every(item => item.title.length <= 200))
  assert.ok((body.more as number) > 0)
})

test('U7: вложения не скачиваются и считаются', async () => {
  const root = project(withBase(BASE))
  const storage = '<p>Текст страницы</p><ac:image><ri:attachment ri:filename="a.png"/></ac:image><ac:link><ri:attachment ri:filename="b.pdf"/><ac:plain-text-link-body><![CDATA[документ]]></ac:plain-text-link-body></ac:link>'
  const { http, calls } = fakeHttp(() => confluence(storage))
  const body = await fetchPage(PAGE, deps(root, http)) as { losses: { attachments: number } }
  assert.equal(body.losses.attachments, 2)
  assert.equal(calls.length, 1)
})

test('U10a: fetch печатает счётчики потерь, в том числе нулевые', async () => {
  const root = project(withBase(BASE))
  const lossy = fakeHttp(() => confluence('<p>Текст</p><ac:structured-macro ac:name="foo"/><ac:image><ri:attachment ri:filename="a.png"/></ac:image>'))
  const first = await fetchPage(PAGE, deps(root, lossy.http)) as { losses: unknown }
  assert.deepEqual(first.losses, { attachments: 1, unknownMacros: { foo: 1 }, containerFallback: false, complexCells: 0 })
  const clean = fakeHttp(() => confluence('<p>Чистая страница с достаточно длинным и осмысленным текстом, чтобы не считаться короткой, и она не содержит ни вложений, ни макросов, ни сложных ячеек таблиц вообще.</p>'))
  const second = await fetchPage(PAGE, deps(root, clean.http)) as { losses: unknown }
  assert.deepEqual(second.losses, { attachments: 0, unknownMacros: {}, containerFallback: false, complexCells: 0 })
})

test('U14: параметр версии игнорируется с пометкой', async () => {
  const root = project(withBase(BASE))
  const { http, calls } = fakeHttp(() => confluence('<p>Текст страницы</p>'))
  const body = await fetchPage(`${PAGE}?version=3`, deps(root, http)) as { versionParamIgnored?: boolean; path: string }
  assert.equal(body.versionParamIgnored, true)
  assert.ok(calls.every(call => !call.url.includes('version=3')))
  assert.equal(JSON.parse(readFileSync(join(root, dirname(body.path), 'meta.json'), 'utf8')).version, 7)
})

test('U15: /display/<space>/<title> разрешается через поиск', async () => {
  const display = `${BASE}/display/DOC/Page%20One`
  const search = (results: unknown[]) => fakeHttp(url => (url.includes('spaceKey=DOC') ? { text: JSON.stringify({ results }) } : confluence('<p>Страница найдена</p>')))
  const one = search([{ id: '55', title: 'Page One' }])
  const root = project(withBase(BASE))
  const body = await fetchPage(display, deps(root, one.http)) as { id: string }
  assert.ok(body.id.endsWith('-55'))
  assert.ok(one.calls.some(call => call.url.includes('/rest/api/content/55')))
  assert.equal(await kindOf(fetchPage(display, deps(project(withBase(BASE)), search([]).http))), 'notfound')
  const many = await fetchPage(display, deps(project(withBase(BASE)), search([{ id: '1', title: 'a' }, { id: '2', title: 'b' }]).http)) as { result: string; options: unknown[] }
  assert.equal(many.result, 'needs-input')
  assert.equal(many.options.length, 2)
})

test('U38: /display/ разрешение с телом null — notfound без падения', async () => {
  const display = `${BASE}/display/DOC/Page%20One`
  const { http } = fakeHttp(url => (url.includes('spaceKey=DOC') ? { text: 'null' } : confluence('<p>Страница найдена</p>')))
  assert.equal(await kindOf(fetchPage(display, deps(project(withBase(BASE)), http))), 'notfound')
})

test('U21: токен не уходит на http не-localhost', async () => {
  const root = project(withBase('http://wiki.example.com'))
  const { http, calls } = fakeHttp(() => confluence('<p>x</p>'))
  assert.equal(await kindOf(fetchPage('http://wiki.example.com/wiki/spaces/A/pages/1/T', deps(root, http))), 'insecure')
  assert.equal(calls.length, 0)
})

test('U22: http://127.0.0.1 разрешён', async () => {
  const root = project(withBase('http://127.0.0.1:8080'))
  const { http, calls } = fakeHttp(() => confluence('<p>Локальная страница</p>'))
  await fetchPage('http://127.0.0.1:8080/pages/viewpage.action?pageId=9', deps(root, http))
  assert.ok(calls[0].headers.Authorization.startsWith('Bearer '))
})

test('U23: чужой хост и порт не получают токен', async () => {
  const root = project(withBase('https://wiki.a.com'))
  const { http, calls } = fakeHttp(() => html('<main><p>Обычная страница с текстом</p></main>'))
  for (const url of ['https://wiki.b.com/wiki/spaces/X/pages/1/T', 'https://wiki.a.com:8443/wiki/spaces/X/pages/1/T']) {
    const answer = await fetchPage(url, deps(root, http)) as { result: string }
    assert.equal(answer.result, 'needs-input')
  }
  await fetchPage('https://wiki.b.com/blog', deps(root, http))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].headers.Authorization, undefined)
})

test('U24: перенаправление на запросе с токеном — ошибка', async () => {
  const root = project(withBase(BASE))
  const { http, calls } = fakeHttp(() => ({ status: 302, headers: { location: 'https://evil.example.com/x' } }))
  assert.equal(await kindOf(fetchPage(PAGE, deps(root, http))), 'redirect')
  assert.equal(calls.length, 1)
})

test('U25: без токена не больше 5 перенаправлений и только на https', async () => {
  const root = project()
  let hops = 0
  const chain = fakeHttp(() => ({ status: 302, headers: { location: `https://a.example/${(hops += 1)}` } }))
  assert.equal(await kindOf(fetchPage('https://a.example/0', deps(root, chain.http))), 'redirect')
  assert.equal(chain.calls.length, 6)
  const down = fakeHttp(() => ({ status: 302, headers: { location: 'http://a.example/x' } }))
  assert.equal(await kindOf(fetchPage('https://a.example/0', deps(root, down.http))), 'redirect')
  assert.equal(down.calls.length, 1)
})

test('U26: токен маскируется в ошибках', async () => {
  const root = project(withBase(BASE))
  const { http } = fakeHttp(() => new Error(`connect failed with ${TOKEN}`))
  try {
    await fetchPage(PAGE, deps(root, http))
    assert.fail('ожидалась ошибка')
  } catch (error) {
    assert.ok(!(error as Error).message.includes(TOKEN))
    assert.ok((error as Error).message.includes('***'))
  }
  const basic = Buffer.from(`a@b.c:${TOKEN}`).toString('base64')
  const withEmail = fakeHttp(() => new Error(`proxy echoed Basic ${basic}`))
  try {
    await fetchPage(PAGE, deps(root, withEmail.http, { CONFLUENCE_PERSONAL_TOKEN: TOKEN, CONFLUENCE_EMAIL: 'a@b.c' }))
    assert.fail('ожидалась ошибка')
  } catch (error) {
    assert.ok(!(error as Error).message.includes(basic))
  }
})

test('U27: Basic с email и Bearer без него', async () => {
  const root = project(withBase(BASE))
  const basic = fakeHttp(() => confluence('<p>Страница</p>'))
  await fetchPage(PAGE, deps(root, basic.http, { CONFLUENCE_PERSONAL_TOKEN: TOKEN, CONFLUENCE_EMAIL: 'a@b.c' }))
  assert.equal(basic.calls[0].headers.Authorization, `Basic ${Buffer.from(`a@b.c:${TOKEN}`).toString('base64')}`)
  const bearer = fakeHttp(() => confluence('<p>Страница</p>'))
  await fetchPage(PAGE, deps(root, bearer.http))
  assert.equal(bearer.calls[0].headers.Authorization, `Bearer ${TOKEN}`)
})

test('U29: нет токена — needs-input без запросов и без записи', async () => {
  const root = project(withBase(BASE))
  const { http, calls } = fakeHttp(() => confluence('<p>x</p>'))
  const answer = await fetchPage(PAGE, deps(root, http, {})) as { result: string }
  assert.equal(answer.result, 'needs-input')
  assert.equal(calls.length, 0)
  assert.equal(existsSync(join(root, 'tmp', 'pages')), false)
})

test('U30: классы ошибок access, network и empty', async () => {
  const root = project(withBase(BASE))
  for (const status of [401, 403]) assert.equal(await kindOf(fetchPage(PAGE, deps(root, fakeHttp(() => ({ status })).http))), 'access')
  assert.equal(await kindOf(fetchPage(PAGE, deps(root, fakeHttp(() => new Error('timeout')).http))), 'network')
  const empty = fakeHttp(() => html('<script>render()</script>'))
  assert.equal(await kindOf(fetchPage('https://example.com/spa', deps(root, empty.http))), 'empty')
  assert.equal(existsSync(join(root, 'tmp', 'pages')), false)
})

test('U30a: недоступная сеть — класс network, прежняя ревизия цела', async () => {
  const root = project()
  const url = 'https://example.com/doc'
  const first = await fetchPage(url, deps(root, fakeHttp(() => html('<main><p>Первая версия страницы, которая достаточно длинная, чтобы не считаться короткой и не вызывать предупреждений при сохранении в хранилище страниц.</p></main>')).http)) as { id: string }
  const failure = Object.assign(new Error('getaddrinfo ENOTFOUND example.com'), { code: 'ENOTFOUND' })
  assert.equal(await kindOf(fetchPage(url, deps(root, fakeHttp(() => failure).http))), 'network')
  assert.ok(readCurrent(root, first.id).markdown.includes('Первая версия'))
})

test('U31: короткая содержательная страница сохраняется с short', async () => {
  const root = project()
  const { http } = fakeHttp(() => html('<main><p>Короткий, но осмысленный текст страницы про конкретный факт.</p></main>'))
  const body = await fetchPage('https://example.com/short', deps(root, http)) as { warnings: string[] }
  assert.deepEqual(body.warnings, ['short'])
})

test('U32: заглушка JavaScript длиннее порога получает looksDynamic', async () => {
  const root = project()
  const filler = 'Оформление страницы приложения без содержимого. '.repeat(10)
  const { http } = fakeHttp(() => html(`<div id="root"></div><noscript>Please enable JavaScript to run this app.</noscript><p>${filler}</p>`))
  const body = await fetchPage('https://example.com/app', deps(root, http)) as { warnings: string[] }
  assert.ok(body.warnings.includes('looksDynamic'))
  assert.ok(!body.warnings.includes('short'))
})

test('review: адрес с логином и паролем отклоняется до запроса', async () => {
  const root = project()
  const { http, calls } = fakeHttp(() => html('<main><p>x</p></main>'))
  assert.equal(await kindOf(fetchPage('https://user:SECRETPW@example.com/x', deps(root, http))), 'usage')
  assert.equal(calls.length, 0)
})

test('review: нетекстовый тип содержимого отклоняется', async () => {
  const root = project()
  const { http } = fakeHttp(() => ({ headers: { 'content-type': 'application/pdf' }, text: '%PDF' }))
  assert.equal(await kindOf(fetchPage('https://example.com/a.pdf', deps(root, http))), 'unsupported')
})

test('review: слишком большой ответ отклоняется', async () => {
  const root = project()
  const { http } = fakeHttp(() => ({ headers: { 'content-type': 'text/html' }, text: 'x'.repeat(5 * 1024 * 1024 + 1) }))
  assert.equal(await kindOf(fetchPage('https://example.com/big', deps(root, http))), 'too-large')
})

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
  assert.ok(answer.question.includes('CONFLUENCE_PERSONAL_TOKEN в окружении терминала'))
})

test('U37: нечисловая не-URL строка по-прежнему usage', async () => {
  const answer = await kindOf(fetchPage('не ссылка', deps(project(), fakeHttp(() => confluence('<p>x</p>')).http, {})))
  assert.equal(answer, 'usage')
})
