import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanLog, collectCiLog, excerptOf, EXCERPT_LIMIT } from '../src/ci-log.mts'
import { fakeProvider } from './fake.mts'
import type { FakeData } from './fake.mts'
import { pull } from './helpers.mts'

const REPO = { host: 'git.example.org', owner: 'team', repo: 'app' }
const noise = (count: number) => Array.from({ length: count }, (_, i) => ` ✓ src/prisma-error.helpers.spec.ts test ${i}`)

test('cleanLog убирает таймстемпы, ANSI и CR', () => {
  assert.equal(cleanLog('2026-12-28T13:10:44.945Z \u001b[31mFAIL\u001b[39m a\r\n2026-12-28T13:10:45Z b\n'), 'FAIL a\nb')
})

test('короткий лог отдаётся целиком', () => {
  assert.deepEqual(excerptOf('a\nb'), { excerpt: 'a\nb', truncated: false })
})

test('аннотации ::error идут первыми, дальше куски вокруг ошибок без шума', () => {
  const log = [...noise(300), ' FAIL  src/x.spec.ts > читает', 'Error: Test timed out', ...noise(300), '::error file=x.spec.ts,line=70::Error: timed out%0Aподробности'].join('\n')
  const { excerpt, truncated } = excerptOf(log)
  assert.ok(truncated)
  assert.ok(excerpt.startsWith('::error file=x.spec.ts,line=70::Error: timed out\nподробности'))
  assert.match(excerpt, /FAIL {2}src\/x\.spec\.ts > читает\nError: Test timed out/)
  assert.ok(excerpt.length <= EXCERPT_LIMIT)
  assert.ok(!excerpt.includes('test 100\n'))
})

test('без признаков ошибки берётся конец лога', () => {
  const log = [...noise(500), 'последняя строка'].join('\n')
  const { excerpt, truncated } = excerptOf(log)
  assert.ok(truncated && excerpt.endsWith('последняя строка') && excerpt.length <= EXCERPT_LIMIT)
})

const FAILED: Partial<FakeData> = {
  ciChecks: { h2: { state: 'failure', checks: [
    { name: 'build', url: '/team/app/actions/runs/7/jobs/1' },
    { name: 'external', url: 'https://ci.example.com/1' },
  ] } },
  runJobs: { 7: [{ id: 80, name: 'lint' }, { id: 81, name: 'check' }] },
  jobSteps: { 81: [{ number: 9, name: 'Test', status: 'failure' }, { number: 10, name: 'Complete job', status: 'failure' }] },
  stepLogs: { '81:9': '2026-12-28T13:10:44Z Error: boom' },
}
const collect = (data: Partial<FakeData>) => {
  const saved: Record<string, string> = {}
  const provider = fakeProvider({ me: 'me', pulls: [pull({ number: 42 })], ...data })
  const result = collectCiLog(provider, 42, REPO, (name, text) => { saved[name] = text; return `/root/tmp/ci/42/${name}` })
  return { result, saved }
}

test('берёт упавшие шаги джобы по индексу, внешний CI помечает unavailable', async () => {
  const { result, saved } = collect(FAILED)
  assert.deepEqual(await result, { state: 'failure', checks: [
    { name: 'build', url: '/team/app/actions/runs/7/jobs/1', steps: [{ name: 'Test', log: '/root/tmp/ci/42/81-9.log', excerpt: 'Error: boom', truncated: false }] },
    { name: 'external', url: 'https://ci.example.com/1', unavailable: 'проверка не из Forgejo Actions' },
  ] })
  assert.deepEqual(saved, { '81-9.log': 'Error: boom' })
})

test('404 на лог — unavailable, 500 — ошибка команды', async () => {
  const missing = await collect({ ...FAILED, logError: Object.assign(new Error('HTTP 404'), { status: 404 }) }).result
  assert.match((missing.checks[0] as { unavailable: string }).unavailable, /HTTP 404/)
  await assert.rejects(collect({ ...FAILED, logError: Object.assign(new Error('HTTP 500'), { status: 500 }) }).result, /HTTP 500/)
})
