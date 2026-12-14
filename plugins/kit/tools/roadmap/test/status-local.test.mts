import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { rmSync } from 'node:fs'
import { test } from 'node:test'
import { run as runCli } from '../cli/run.mts'
import { launchesFile, readLaunches } from '../src/launches.mts'
import { statusOf } from '../src/status.mts'
import type { Runner } from '../src/types.mts'
import { TOTALS_STATE_STEPS, TOTALS_STEP_LINES, addWorktree, commitAll, git, launchRepo, launchRunner, pushAll, read, recordLaunch, repoWithOrigin, roadmapMd, stateJson, write } from './support.mts'

const STATE = 'docs/rm/roadmap-state.json'

function cli(root: string, argv: string[], runner?: Runner): string {
  let out = ''
  runCli(argv, { cwd: root, out: text => { out += text }, ...(runner ? { runner } : {}) })
  return out
}
const stepOf = (res: ReturnType<typeof statusOf>, id: string, slug = 'rm') =>
  res.result === 'ok' ? res.roadmaps.find(roadmap => roadmap.slug === slug)?.steps.find(step => step.id === id) : undefined
const registered = (work: string) => readLaunches(launchesFile(launchRunner().run, work))

function closeIn(root: string, id: string): void {
  const state = JSON.parse(read(root, STATE)) as { steps: { id: string; status: string }[] }
  state.steps.find(step => step.id === id)!.status = 'closed'
  write(root, STATE, `${JSON.stringify(state, null, 2)}\n`)
}

test('PL-U44: шаг из реестра показан как in-flight (локально, ветка X)', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])
  recordLaunch(work, { id: '1', branch: 'KEY-1', path: addWorktree(work, 'KEY-1') })
  const { run } = launchRunner()

  const res = statusOf(work, { run, env: {} })

  assert.equal(stepOf(res, '1')?.status, 'in-flight')
  assert.equal(stepOf(res, '1')?.local?.branch, 'KEY-1')
  assert.equal(stepOf(res, '2')?.status, 'ready')
  assert.match(cli(work, ['status', 'rm', '--text'], run), /rm 1 in-flight \(локально, ветка KEY-1\)/)
})

test('PL-U46: status снимает запись, когда шаг закрыт в origin или роадмап удалён', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])
  recordLaunch(work, { id: '1', branch: 'KEY-1', path: addWorktree(work, 'KEY-1') })
  closeIn(work, '1')
  commitAll(work, 'close 1')
  git(work, 'push', '-q', 'origin', 'trunk')
  const { run } = launchRunner()

  const res = statusOf(work, { run, env: {} })

  assert.equal(stepOf(res, '1')?.status, 'closed')
  assert.deepEqual(registered(work), [])

  const gone = launchRepo([{ id: '1' }])
  recordLaunch(gone.work, { id: '1', branch: 'KEY-1', path: addWorktree(gone.work, 'KEY-1') })
  git(gone.work, 'rm', '-q', '-r', 'docs/rm')
  commitAll(gone.work, 'удалить роадмап')
  git(gone.work, 'push', '-q', 'origin', 'trunk')

  statusOf(gone.work, { run, env: {} })

  assert.deepEqual(registered(gone.work), [])
})

test('PL-U47: запись остаётся, пока шаг не закрыт в origin, даже если close уже выполнен в ветке', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])
  const path = addWorktree(work, 'KEY-1')
  recordLaunch(work, { id: '1', branch: 'KEY-1', path })
  closeIn(path, '1')
  commitAll(path, 'close 1 in branch')
  const { run } = launchRunner()

  const res = statusOf(work, { run, env: {} })

  assert.equal(stepOf(res, '1')?.status, 'in-flight')
  assert.equal(registered(work).length, 1)
})

test('PL-U48: status помечает запись без каталога worktree и подсказывает --forget', () => {
  const { work } = launchRepo([{ id: '1' }])
  recordLaunch(work, { id: '1', branch: 'KEY-1', path: join(dirname(work), 'gone') })
  const { run } = launchRunner()

  const res = statusOf(work, { run, env: {} })

  assert.equal(stepOf(res, '1')?.local?.missing, true)
  assert.match(cli(work, ['status', 'rm', '--text'], run), /launch --forget 1 --roadmap rm/)
})

test('PL-U54: status A не помечает шаг записью реестра другого роадмапа с тем же идентификатором', () => {
  const { work } = launchRepo([{ id: '1' }], { other: [{ id: '1', jira: 'OTH-1' }] })
  recordLaunch(work, { id: '1', branch: 'OTH-1', path: addWorktree(work, 'OTH-1') }, 'other')
  const { run } = launchRunner()

  const res = statusOf(work, { slug: 'rm', run, env: {} })

  assert.equal(stepOf(res, '1')?.status, 'ready')
})

test('PL-U61: status выводит те же точные итоги', () => {
  const { work } = repoWithOrigin()
  write(work, 'docs/feat/2026-01-01-feat-roadmap.md', roadmapMd(...TOTALS_STEP_LINES))
  write(work, 'docs/feat/roadmap-state.json', stateJson(TOTALS_STATE_STEPS))
  commitAll(work, 'init')
  pushAll(work)

  const text = cli(work, ['status', 'feat', '--text'], launchRunner().run)

  assert.match(text, /Сумма: вручную 8–13д, с агентом 4\.5–8д/)
  assert.match(text, /Осталось: вручную 7–11д, с агентом 4–7д/)
  assert.match(text, /Критический путь: вручную 4–6д, с агентом 2\.5–4д \(4 → 5\)/)
})

test('PL-U64: все шаги закрыты, папка существует — status и estimate подсказывают finish', () => {
  const { work } = launchRepo([{ id: '1', checked: true }, { id: '2', checked: true }])

  const status = cli(work, ['status', 'rm', '--text'], launchRunner().run)
  const estimate = cli(work, ['estimate', 'rm', '--text'])

  assert.match(status, /finish rm --dry-run/)
  assert.match(estimate, /finish rm --dry-run/)
})

test('PL-U65: подсказки finish нет, пока есть незакрытые шаги', () => {
  const { work } = launchRepo([{ id: '1', checked: true }, { id: '2' }])

  const status = cli(work, ['status', 'rm', '--text'], launchRunner().run)
  const estimate = cli(work, ['estimate', 'rm', '--text'])

  assert.doesNotMatch(status, /finish/)
  assert.doesNotMatch(estimate, /finish/)
})

test('PL-U66: подсказки finish нет, когда папка роадмапа уже удалена', () => {
  const { work } = launchRepo([{ id: '1', checked: true }, { id: '2', checked: true }])
  rmSync(join(work, 'docs/rm'), { recursive: true })

  const status = cli(work, ['status', 'rm', '--text'], launchRunner().run)
  const estimate = cli(work, ['estimate', 'rm', '--text'])

  assert.doesNotMatch(status, /finish/)
  assert.doesNotMatch(estimate, /finish/)
})
