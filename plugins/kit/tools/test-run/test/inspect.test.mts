import assert from 'node:assert/strict'
import test from 'node:test'
import { cli, git, listen, freePort, project, write } from './support.mts'

test('preflight выполняет infraCheck из local-конфига поверх общего', async () => {
  const root = project({ infraCheck: 'false', apps: [{ name: 'api', start: 'npm start' }] })
  assert.equal((await cli(root, 'preflight')).code, 2)

  write(root, '.claude/dev-conventions.local.json', JSON.stringify({ testing: { infraCheck: 'true' } }))
  const { code, body } = await cli(root, 'preflight')

  assert.equal(code, 0)
  assert.deepEqual(body.apps, [{ name: 'api', start: 'npm start' }])
})

test('preflight не печатает команду проверки инфраструктуры с паролем', async () => {
  const root = project({ infraCheck: 'false postgres://user:s3cret@localhost/db' })
  const { code, body } = await cli(root, 'preflight')

  assert.equal(code, 2)
  assert.doesNotMatch(body.reason, /s3cret/)
})

test('preflight проверяет DATABASE_URL и не печатает пароль', async () => {
  const root = project()
  const db = await listen()
  write(root, '.env', `DATABASE_URL="postgres://user:s3cret@localhost:${db.port}/app"\n`)

  const up = await cli(root, 'preflight')
  await db.close()
  const down = await cli(root, 'preflight')

  assert.equal(up.code, 0)
  assert.equal(up.body.suggestedInfraCheck, `nc -z localhost ${db.port}`)
  assert.equal(down.code, 2)
  assert.equal(down.body.result, 'blocked')
  assert.match(down.body.reason, new RegExp(`localhost:${db.port}`))
  assert.doesNotMatch(JSON.stringify([up.body, down.body]), /s3cret/)
})

test('preflight спрашивает, когда проверить инфраструктуру нечем', async () => {
  const { code, body } = await cli(project(), 'preflight')

  assert.equal(code, 2)
  assert.equal(body.result, 'needs-input')
})

test('preflight берёт приложения из скриптов start:*', async () => {
  const root = project({ infraCheck: 'true' })
  write(root, 'package.json', JSON.stringify({ scripts: { 'start:api': 'x', build: 'y' } }))

  assert.deepEqual((await cli(root, 'preflight')).body.apps, [{ name: 'api', start: 'npm run start:api' }])
})

test('inspect собирает задачу, документы, e2e, поверхности и пути', async () => {
  const root = project({ surfaces: [{ paths: 'apps/api/**', kind: 'api' }] })
  git(root, 'switch', '-qc', 'feat/ACD-7-login')
  write(root, 'apps/api/src/login.ts', 'x')
  write(root, 'libs/shared.ts', 'x')
  write(root, 'apps/web-e2e/playwright.config.ts', 'x')
  write(root, 'package.json', JSON.stringify({ scripts: { 'test:e2e': 'playwright test' } }))
  write(root, 'docs/auth/steps/login/design.md', 'x')
  write(root, 'docs/auth/roadmap-state.json', JSON.stringify({ steps: [{ ticket: 'ACD-7', stepFolder: 'docs/auth/steps/login/' }] }))
  write(root, 'docs/notes.md', 'про ACD-7')
  write(root, 'docs/other.md', 'про ACD-70')

  const { code, body } = await cli(root, 'inspect')

  assert.equal(code, 0)
  assert.equal(body.ticket, 'ACD-7')
  assert.deepEqual(body.documents, ['docs/auth/roadmap-state.json', 'docs/auth/steps/login/design.md', 'docs/notes.md'])
  assert.deepEqual(body.e2e.map((item: { path: string }) => item.path).sort(), ['apps/web-e2e', 'apps/web-e2e/playwright.config.ts', 'package.json'])
  assert.deepEqual(body.surfaces.api, ['apps/api/src/login.ts'])
  assert.ok(body.surfaces.unclassified.includes('libs/shared.ts'))
  assert.match(body.planPath, /^docs\/auth\/steps\/login\/\d{4}-\d{2}-\d{2}-ACD-7-test-plan\.md$/)
  assert.equal(body.reportPath, body.planPath.replace('-test-plan.md', '-test-report.md'))
  assert.match(body.run, /^\d{4}-\d{2}-\d{2}-\d{4}$/)
  assert.equal(body.evidenceDir, `tmp/reports/${body.run}/`)
})

test('inspect без шага роадмапа кладёт план и отчёт в tmp', async () => {
  const root = project({ e2e: [{ paths: 'e2e/**', command: 'npx playwright test' }] })
  git(root, 'switch', '-qc', 'feat/login')

  const { body } = await cli(root, 'inspect')

  assert.equal(body.ticket, null)
  assert.match(body.planPath, /^tmp\/test-plans\/\d{4}-\d{2}-\d{2}-feat-login-test-plan\.md$/)
  assert.match(body.reportPath, /^tmp\/reports\/\d{4}-\d{2}-\d{2}-feat-login-test-report\.md$/)
  assert.deepEqual(body.e2e, [{ path: 'e2e/**', command: 'npx playwright test' }])
})

test('inspect распознаёт Nx target e2e независимо от имени папки', async () => {
  const root = project()
  write(root, 'nx.json', '{}')
  write(root, 'apps/shop/project.json', JSON.stringify({ name: 'shop', targets: { e2e: {} } }))

  const { body } = await cli(root, 'inspect')

  assert.deepEqual(body.e2e, [{ path: 'apps/shop', command: 'npx nx run shop:e2e' }])
})

test('inspect читает project.json с комментариями и хвостовыми запятыми', async () => {
  const root = project()
  write(root, 'nx.json', '{}')
  write(root, 'apps/admin-app/project.json', `{
  // имя проекта; "url": "http://x" в строке не комментарий
  "name": "admin-app", /* блок */
  "targets": { "e2e": { "options": { "url": "http://localhost//app" }, }, },
}
`)

  const { code, body } = await cli(root, 'inspect')

  assert.equal(code, 0)
  assert.deepEqual(body.e2e, [{ path: 'apps/admin-app', command: 'npx nx run admin-app:e2e' }])
})

test('неизвестная команда даёт код 2', async () => {
  assert.equal((await cli(project(), 'nope')).code, 2)
  assert.ok(await freePort())
})
