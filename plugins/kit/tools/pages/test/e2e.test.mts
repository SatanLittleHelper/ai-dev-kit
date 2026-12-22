import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { project } from './project.mts'

const exec = promisify(execFile)
const MAIN = join(import.meta.dirname, '..', 'cli', 'main.mts')
const TOKEN = 'e2e-token'

interface Seen { url: string; authorization?: string }

async function serve(handler: (url: string, count: number) => { type: string; body: string }): Promise<{ server: Server; origin: string; seen: Seen[] }> {
  const seen: Seen[] = []
  let count = 0
  const server = createServer((request, response) => {
    seen.push({ url: request.url ?? '', authorization: request.headers.authorization })
    const answer = handler(request.url ?? '', (count += 1))
    response.writeHead(200, { 'content-type': answer.type })
    response.end(answer.body)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen }
}

async function pages(cwd: string, env: Record<string, string>, ...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const result = await exec('node', [MAIN, ...args], { cwd, env: { PATH: process.env.PATH ?? '', ...env } })
    return { code: 0, ...result }
  } catch (error) {
    const failure = error as { code: number; stdout: string; stderr: string }
    return { code: failure.code, stdout: failure.stdout, stderr: failure.stderr }
  }
}

const storage = (n: number) => `<h1>V${n}</h1><p>${'Содержательный текст версии. '.repeat(10)}</p>`
const confluenceBody = (n: number) => JSON.stringify({ title: `Страница ${n}`, version: { number: n }, body: { storage: { value: storage(n) } } })
const config = (origin: string) => ({ '.claude/dev-conventions.json': JSON.stringify({ pages: { confluence: { baseUrl: origin } } }) })

test('E1: fetch → outline → read на обычной странице', async t => {
  const { server, origin, seen } = await serve(() => ({ type: 'application/json', body: confluenceBody(1) }))
  t.after(() => server.close())
  const root = project(config(origin))
  const env = { CONFLUENCE_PERSONAL_TOKEN: TOKEN }
  const fetched = await pages(root, env, 'fetch', `${origin}/pages/viewpage.action?pageId=100`)
  assert.equal(fetched.code, 0)
  const body = JSON.parse(fetched.stdout)
  assert.equal(body.result, 'ok')
  assert.ok(Buffer.byteLength(fetched.stdout) <= 8192)
  assert.ok(existsSync(join(root, body.path)))
  assert.equal(seen[0].authorization, `Bearer ${TOKEN}`)
  assert.ok(!fetched.stdout.includes(TOKEN) && !fetched.stderr.includes(TOKEN))
  const outline = JSON.parse((await pages(root, env, 'outline', body.id)).stdout)
  assert.equal(outline.outline[0].title, 'V1')
  const section = JSON.parse((await pages(root, env, 'read', body.id, '--section', 'V1')).stdout)
  assert.ok(section.text.startsWith('# V1'))
})

test('E2: произвольный URL уходит без токена', async t => {
  const { server, origin, seen } = await serve(() => ({ type: 'text/html', body: `<html><head><title>Plain</title></head><body><main><p>${'Обычная страница. '.repeat(20)}</p></main></body></html>` }))
  t.after(() => server.close())
  const root = project()
  const result = await pages(root, { CONFLUENCE_PERSONAL_TOKEN: TOKEN }, 'fetch', `${origin}/plain`)
  assert.equal(result.code, 0)
  assert.equal(seen[0].authorization, undefined)
})

test('E3: коды выхода 0, 1 и 2', async t => {
  const { server, origin } = await serve(() => ({ type: 'text/html', body: `<main><p>${'Текст страницы. '.repeat(20)}</p></main>` }))
  t.after(() => server.close())
  const root = project()
  assert.equal((await pages(root, {}, 'fetch', `${origin}/ok`)).code, 0)
  assert.equal((await pages(root, {}, 'fetch', 'http://127.0.0.1:1/x')).code, 1)
  assert.equal((await pages(root, {}, 'fetch')).code, 2)
  const failing = project(config('http://127.0.0.1:1'))
  const masked = await pages(failing, { CONFLUENCE_PERSONAL_TOKEN: TOKEN, CONFLUENCE_EMAIL: 'a@b.c' }, 'fetch', 'http://127.0.0.1:1/pages/viewpage.action?pageId=1')
  assert.equal(masked.code, 1)
  for (const secret of [TOKEN, Buffer.from(`a@b.c:${TOKEN}`).toString('base64')]) assert.ok(!masked.stdout.includes(secret) && !masked.stderr.includes(secret))
})

test('E4: search через CLI и fetch по pageId из результатов', async t => {
  const { server, origin, seen } = await serve(url => url.includes('/rest/api/content/search')
    ? { type: 'application/json', body: JSON.stringify({ results: Array.from({ length: 12 }, (_, index) => ({ id: String(100 + index), title: `Страница ${index}`, space: { key: 'DEV' }, _links: { base: origin, webui: `/spaces/DEV/pages/${100 + index}/Str` } })) }) }
    : { type: 'application/json', body: confluenceBody(2) })
  t.after(() => server.close())
  const root = project(config(origin))
  const env = { CONFLUENCE_PERSONAL_TOKEN: TOKEN }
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

test('I2: параллельные fetch одного id не смешивают ревизии', async t => {
  const { server, origin } = await serve((_url, count) => ({ type: 'application/json', body: confluenceBody(count) }))
  t.after(() => server.close())
  const root = project(config(origin))
  const env = { CONFLUENCE_PERSONAL_TOKEN: TOKEN }
  const url = `${origin}/pages/viewpage.action?pageId=100`
  const results = await Promise.all([pages(root, env, 'fetch', url), pages(root, env, 'fetch', url), pages(root, env, 'fetch', url)])
  // Блокировка не гарантирует победителя: допустим успех или понятная ошибка busy, но не повреждённое состояние.
  for (const result of results.filter(item => item.code !== 0)) assert.equal(JSON.parse(result.stdout).kind, 'busy')
  const settled = await pages(root, env, 'fetch', url)
  assert.equal(settled.code, 0)
  const id = JSON.parse(settled.stdout).id
  const dir = join(root, 'tmp', 'pages', id)
  assert.equal(readdirSync(dir).length, 2)
  const revision = readFileSync(join(dir, 'current'), 'utf8').trim()
  const meta = JSON.parse(readFileSync(join(dir, revision, 'meta.json'), 'utf8'))
  assert.equal(readFileSync(join(dir, revision, 'page.md'), 'utf8').split('\n')[0], `# V${meta.version}`)
})

test('I3: чтение во время обновления видит целую пару', async t => {
  const { server, origin } = await serve((_url, count) => ({ type: 'application/json', body: confluenceBody(count) }))
  t.after(() => server.close())
  const root = project(config(origin))
  const env = { CONFLUENCE_PERSONAL_TOKEN: TOKEN }
  const url = `${origin}/pages/viewpage.action?pageId=100`
  const first = JSON.parse((await pages(root, env, 'fetch', url)).stdout)
  const updates = (async () => { for (let index = 0; index < 8; index += 1) await pages(root, env, 'fetch', url) })()
  const reads = await Promise.all(Array.from({ length: 24 }, () => pages(root, env, 'read', first.id)))
  await updates
  for (const result of reads) {
    assert.equal(result.code, 0)
    const body = JSON.parse(result.stdout)
    assert.equal(body.text.split('\n')[0], `# V${body.version}`)
  }
})
