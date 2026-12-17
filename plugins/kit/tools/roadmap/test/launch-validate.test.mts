import assert from 'node:assert/strict'
import { test } from 'node:test'
import { launchSteps } from '../src/launch.mts'
import type { LaunchOptions } from '../src/launch.mts'
import { launchesFile, readLaunches } from '../src/launches.mts'
import { addWorktree, ghPrs, git, inFlightPr, launchRepo, launchRunner, recordLaunch, stateJson, stepState } from './support.mts'
import type { RunnerCall } from './support.mts'

const launch = (work: string, ids: string[], options: Partial<LaunchOptions> = {}, runner = launchRunner()) =>
  ({ res: launchSteps(work, { roadmap: 'rm', ids, run: runner.run, config: {}, ...options }), calls: runner.calls })
const reasonOf = (res: { result: string; reason?: string }): string => res.result === 'blocked' ? res.reason ?? '' : ''
const added = (calls: RunnerCall[]): RunnerCall[] => calls.filter(call => call.command === 'git' && call.args[0] === 'worktree' && call.args[1] === 'add')
const registered = (work: string) => readLaunches(launchesFile(launchRunner().run, work))
const worktreeCount = (work: string): number => git(work, 'worktree', 'list').split('\n').length

test('PL-U1: больше трёх шагов — отказ до изменений', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }])

  const { res, calls } = launch(work, ['1', '2', '3', '4'])

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /не больше 3/)
  assert.equal(added(calls).length, 0)
  assert.deepEqual(registered(work), [])
})

test('PL-U2: неизвестный идентификатор шага — отказ', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])

  const { res } = launch(work, ['1', '9'])

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /Шаг 9: не найден/)
  assert.equal(worktreeCount(work), 1)
})

test('PL-U3: шаг blocked отклонён с указанием, чего он ждёт', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }, { id: '5', depends: ['1', '2'] }])

  const { res } = launch(work, ['5'])

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /ждёт: 1, 2/)
})

test('PL-U4: закрытый шаг отклонён', () => {
  const { work } = launchRepo([{ id: '1', checked: true }, { id: '2' }])

  const { res } = launch(work, ['1'])

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /Шаг 1: закрыт/)
})

test('PL-U5: шаг в работе в PR отклонён', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])
  inFlightPr(work, 'pr-1', [stepState('1', { ticket: 'KEY-1', status: 'plan-drafted' }), stepState('2', { ticket: 'KEY-2' })])
  const runner = launchRunner({ gh: ghPrs([{ number: 380, head: 'pr-1', files: ['docs/rm/roadmap-state.json'] }]) })

  const { res } = launch(work, ['1'], {}, runner)

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /PR #380/)

  const offline = launch(work, ['2'], {}, launchRunner({ gh: () => ({ code: 1, stdout: '', stderr: 'нет сети' }) })).res
  assert.equal(offline.result, 'blocked')
  assert.match(reasonOf(offline), /не удалось получить список открытых PR/i)
})

test('PL-U6: шаг «стеком на PR» отклонён', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2', depends: ['1'] }])
  inFlightPr(work, 'pr-1', [stepState('1', { ticket: 'KEY-1', status: 'closed' }), stepState('2', { ticket: 'KEY-2', dependsOn: ['1'] })])
  const runner = launchRunner({ gh: ghPrs([{ number: 381, head: 'pr-1', files: ['docs/rm/roadmap-state.json'] }]) })

  const { res } = launch(work, ['2'], {}, runner)

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /стек на PR не поддерживается/)
})

test('PL-U7: один недопустимый шаг останавливает весь запуск', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }, { id: '3', checked: true }])

  const { res, calls } = launch(work, ['1', '2', '3'])

  assert.equal(res.result, 'blocked')
  assert.equal(added(calls).length, 0)
  assert.equal(worktreeCount(work), 1)
  assert.deepEqual(registered(work), [])
})

test('PL-U8: причины по всем недопустимым шагам приходят разом', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '3', checked: true }, { id: '5', depends: ['1'] }])

  const { res } = launch(work, ['1', '3', '5'])

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /Шаг 3: закрыт/)
  assert.match(reasonOf(res), /Шаг 5: ждёт/)
})

test('PL-U9: шаг с Jira: TBD без ключа отклонён', () => {
  const { work } = launchRepo([{ id: '2', jira: 'TBD' }])

  const { res } = launch(work, ['2'])

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /jira-writer/)
  assert.match(reasonOf(res), /--no-ticket/)
  assert.doesNotMatch(reasonOf(res), /--no-tracker/)
  const stray = launch(work, ['2'], { tickets: { '2': 'ACD-300', '9': 'ACD-301' } }).res
  assert.equal(stray.result, 'blocked')
  assert.match(reasonOf(stray), /не входящих в запуск: 9/)
})

test('PL-U9b: --no-ticket запускает шаг с Jira: TBD в ветке <роадмап>-<шаг>', () => {
  const { work } = launchRepo([{ id: '2', jira: 'TBD' }, { id: '3', jira: 'TBD' }])

  const { res } = launch(work, ['2', '3'], { noTicket: true, backend: 'git', dryRun: true })

  assert.equal(res.result, 'ok')
  if (res.result !== 'ok') return
  assert.deepEqual(res.steps.map(step => [step.id, step.branch, step.ticket]), [['2', 'rm-2', undefined], ['3', 'rm-3', undefined]])
  assert.match(res.steps[0].prompt, /без тикета/)
})

test('PL-U9c: --ticket для шага имеет приоритет над --no-ticket', () => {
  const { work } = launchRepo([{ id: '2', jira: 'TBD' }, { id: '3', jira: 'TBD' }])

  const { res } = launch(work, ['2', '3'], { noTicket: true, tickets: { '2': 'ACD-300' }, backend: 'git', dryRun: true })

  assert.equal(res.result, 'ok')
  if (res.result !== 'ok') return
  assert.deepEqual(res.steps.map(step => step.branch), ['ACD-300', 'rm-3'])
})

test('PL-U15: совпавший путь двух шагов — пересечение', () => {
  const { work } = launchRepo([{ id: '1', touches: ['apps/web/x'] }, { id: '2', touches: ['apps/web/x'] }])

  const { res, calls } = launch(work, ['1', '2'], { backend: 'git' })

  assert.equal(res.result, 'needs-input')
  assert.match(res.result === 'needs-input' ? res.question : '', /apps\/web\/x/)
  assert.equal(added(calls).length, 0)
})

test('PL-U16: вложенный путь считается пересечением', () => {
  const { work } = launchRepo([{ id: '1', touches: ['apps/web/x'] }, { id: '2', touches: ['apps/web/x/y'] }])

  const { res } = launch(work, ['1', '2'], { backend: 'git' })

  assert.equal(res.result, 'needs-input')
  assert.match(res.result === 'needs-input' ? res.question : '', /apps\/web\/x\/y/)
})

test('PL-U43: --dry-run показывает план и ничего не меняет (кроме обновления ссылок origin через fetch)', () => {
  const { work } = launchRepo([{ id: '1', touches: ['apps/a'] }, { id: '2', touches: ['apps/a/b'] }, { id: '3' }, { id: '9', checked: true }])
  recordLaunch(work, { id: '9', branch: 'KEY-9', path: '/gone' })

  const { res, calls } = launch(work, ['1', '2', '3'], { dryRun: true, confirmOverlap: true })

  assert.equal(res.result, 'ok')
  if (res.result === 'ok') {
    assert.equal(res.dryRun, true)
    assert.equal(res.backend, 'git')
    assert.deepEqual(res.steps.map(step => step.branch), ['KEY-1', 'KEY-2', 'KEY-3'])
    assert.deepEqual(res.overlaps, [{ steps: ['1', '2'], path: 'apps/a/b' }])
  }
  assert.equal(added(calls).length, 0)
  assert.equal(worktreeCount(work), 1)
  assert.deepEqual(registered(work).map(entry => entry.id), ['9'])
})

test('PL-U45: launch отклоняет шаг, уже записанный в реестре', () => {
  const { work } = launchRepo([{ id: '1' }])
  recordLaunch(work, { id: '1', branch: 'KEY-1', path: addWorktree(work, 'KEY-1') })

  const { res } = launch(work, ['1'])

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /запущен локально в ветке KEY-1/)
})
