import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { sandbox, useFakeJira } from './support.mts'

const fake = useFakeJira()
const enabled = { worklog: { enabled: true } }
const iso = (hour: number): string => new Date(2026, 11, 24, hour).toISOString()

function box(open: number[] = [], jira: Record<string, unknown> = enabled) {
  const result = sandbox(fake, { jira })
  writeFileSync(join(result.cwd, 'timeline.json'), JSON.stringify({
    key: 'ABC-1', open, pulls: [{ number: 3, createdAt: iso(10), mergedAt: iso(16), events: [], commits: [{ sha: 'a', date: iso(9) }] }],
  }))
  return result
}
const BASE = ['worklog', 'ABC-1', '--timeline', 'timeline.json', '--dev-minutes', '90']

test('выключено по умолчанию, без timeline — запрос на него', async () => {
  assert.deepEqual(JSON.parse((await box([], {}).run(['worklog', 'ABC-1'])).stdout), { result: 'skipped', reason: 'disabled' })
  assert.deepEqual(JSON.parse((await box().run(['worklog', 'ABC-1'])).stdout), { result: 'needs-timeline' })
})

test('открытый PR стека откладывает списание', async () => {
  assert.deepEqual(JSON.parse((await box([4]).run(BASE)).stdout), { result: 'skipped', reason: 'stack-open', open: [4] })
})

test('без --confirm только показ, с ним запись, повтор без дублей', async () => {
  const target = box()
  const preview = JSON.parse((await target.run(BASE)).stdout)
  assert.equal(preview.result, 'preview')
  assert.equal(fake.state.worklogs.length, 0)

  assert.equal((await target.run([...BASE, '--confirm'])).code, 0)
  assert.deepEqual(fake.state.worklogs.map(item => item.timeSpentSeconds), [5400, 21600])

  const again = JSON.parse((await target.run([...BASE, '--confirm'])).stdout)
  assert.deepEqual(again.recorded, ['development', 'waiting'])
  assert.equal(fake.state.worklogs.length, 2)
})

test('jira.dryRun не даёт писать, отказ Jira — ненулевой код', async () => {
  const dry = await box([], { ...enabled, dryRun: true }).run([...BASE, '--confirm'])
  assert.equal(JSON.parse(dry.stdout).status, 'dry-run')
  assert.equal(fake.state.worklogs.length, 0)

  fake.state.writeMode = 'rejected'
  const rejected = await box().run([...BASE, '--confirm'])
  assert.notEqual(rejected.code, 0)
  assert.match(rejected.stderr, /HTTP 403\. .*Нет права списывать время/)
})

test('без --dev-minutes разработка берётся из оценки и помечается', async () => {
  const preview = JSON.parse((await box().run(['worklog', 'ABC-1', '--timeline', 'timeline.json'])).stdout)
  assert.equal(preview.sources.development, 'оценка')
  assert.equal(preview.entries[0].minutes, 30)
})
