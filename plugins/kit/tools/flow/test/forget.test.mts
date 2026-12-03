import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { run } from '../cli/run.mts'
import { forgetTasks } from '../src/forget.mts'
import { begin, closeThrough, initTestRepository, tempRoot } from './support.mts'

const taskFile = (root: string, id: string): string => join(root, 'tmp', 'flow', `${id}.json`)
function withStepDir(root: string, id: string, stepDir: string): void {
  begin(root, id)
  const state = JSON.parse(readFileSync(taskFile(root, id), 'utf8'))
  writeFileSync(taskFile(root, id), JSON.stringify({ ...state, stepDir }))
}
const finished = (root: string, id: string, stepDir: string): void => { withStepDir(root, id, stepDir); closeThrough(root, id, 'pr') }

test('U16: forget удаляет только состояние завершённых задач папки; незавершённые и skipped pr блокируют; check не удаляет', () => {
  const root = tempRoot()
  finished(root, 'DONE1', 'docs/x/steps/s')
  finished(root, 'DONE2', 'docs/x/steps/s')
  writeFileSync(join(root, 'tmp', 'flow', 'other.txt'), 'чужой файл')

  const checked = forgetTasks({ root, stepDir: 'docs/x/steps/s', check: true })
  assert.equal(checked.result, 'ok')
  assert.ok('forgotten' in checked)
  assert.deepEqual([checked.result, checked.forgotten.sort()], ['ok', ['DONE1', 'DONE2']])
  assert.equal(existsSync(taskFile(root, 'DONE1')), true)

  const done = forgetTasks({ root, stepDir: 'docs/x/steps/s' })
  assert.equal(done.result, 'ok')
  assert.ok('forgotten' in done)
  assert.deepEqual([done.result, done.forgotten.sort()], ['ok', ['DONE1', 'DONE2']])
  assert.deepEqual([existsSync(taskFile(root, 'DONE1')), existsSync(taskFile(root, 'DONE2')), existsSync(join(root, 'tmp', 'flow', 'other.txt'))], [false, false, true])

  finished(root, 'OK', 'docs/y/steps/s')
  withStepDir(root, 'LIVE', 'docs/y/steps/s')
  const live = forgetTasks({ root, stepDir: 'docs/y/steps/s' })
  assert.equal(live.result, 'blocked')
  assert.match(live.reason, /LIVE/)
  assert.deepEqual([existsSync(taskFile(root, 'OK')), existsSync(taskFile(root, 'LIVE'))], [true, true])

  withStepDir(root, 'SKIP', 'docs/z/steps/s')
  closeThrough(root, 'SKIP', 'review')
  const state = JSON.parse(readFileSync(taskFile(root, 'SKIP'), 'utf8'))
  state.stages.find((stage: { name: string }) => stage.name === 'pr').status = 'skipped'
  writeFileSync(taskFile(root, 'SKIP'), JSON.stringify(state))
  assert.equal((forgetTasks({ root, stepDir: 'docs/z/steps/s' })).result, 'blocked')

  const none = forgetTasks({ root, stepDir: 'docs/none/steps/s' })
  assert.equal(none.result, 'ok')
  assert.ok('forgotten' in none)
  assert.deepEqual([none.result, none.forgotten], ['ok', []])

  initTestRepository(root) // CLI требует git-репозиторий
  let text = ''
  const code = run(['forget', '--step-dir', 'docs/none/steps/s'], { cwd: root, out: chunk => { text += chunk } })
  assert.deepEqual([code, JSON.parse(text).result], [0, 'ok'])
  const broken = tempRoot()
  withStepDir(broken, 'BAD', 'docs/x/steps/s')
  writeFileSync(taskFile(broken, 'BAD'), '{')
  assert.equal(forgetTasks({ root: broken, stepDir: 'docs/x/steps/s' }).result, 'blocked')
  assert.equal(readFileSync(taskFile(broken, 'BAD'), 'utf8'), '{')

  const blockedLive = run(['forget', '--step-dir', 'docs/y/steps/s', '--check'], { cwd: root, out: chunk => { text = chunk } })
  assert.deepEqual([blockedLive, JSON.parse(text).result], [1, 'blocked']) // штатный код 1 для blocked
})
