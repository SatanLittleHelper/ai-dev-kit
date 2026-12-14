import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { parseArgs } from '../cli/args.mts'
import { forgetLaunch, launchSteps } from '../src/launch.mts'
import { launchesFile, readLaunches } from '../src/launches.mts'
import type { RunResult } from '../src/types.mts'
import { flagValue, git, launchRepo, launchRunner, orcaCreate, orcaStub } from './support.mts'
import type { RunnerCall } from './support.mts'

const registered = (work: string) => readLaunches(launchesFile(launchRunner().run, work))
const reasonOf = (res: { result: string; reason?: string }): string => res.result === 'blocked' ? res.reason ?? '' : ''
const removed = (calls: RunnerCall[]): RunnerCall[] => calls.filter(call => call.command === 'orca' && call.args[0] === 'worktree' && call.args[1] === 'rm')
const agentLaunches = (calls: RunnerCall[]): RunnerCall[] => calls.filter(call => call.command === 'orca' && call.args[0] === 'agent' && call.args[1] === 'launch')
const orcaPath = (work: string, id: string): string => join(dirname(work), `orca-rm-${id}`)
const sibling = (work: string, id: string): string => join(dirname(work), `${work.split('/').pop()}-rm-${id}`)

function orcaLaunch(work: string, create: (args: string[]) => RunResult, ids = ['1'], failAgentFor: string[] = []) {
  const runner = launchRunner({ orca: orcaStub(work, { create, failAgentFor }) })
  return { runner, res: launchSteps(work, { roadmap: 'rm', ids, run: runner.run, config: { agent: 'claude' } }) }
}

test('PL-U35: Orca вернула имя ветки с суффиксом — ошибка и откат', () => {
  const { work } = launchRepo([{ id: '1' }])

  const { runner, res } = orcaLaunch(work, orcaCreate(work, { suffix: '-2' }))

  assert.equal(res.result, 'blocked')
  assert.deepEqual(removed(runner.calls).map(call => flagValue(call.args, '--worktree')), [`path:${orcaPath(work, '1')}`])
  assert.equal(existsSync(orcaPath(work, '1')), false)
  assert.equal(git(work, 'branch', '--list', 'KEY-1-2'), '')
  assert.deepEqual(registered(work), [])
})

test('PL-U36: git: фактическая ветка worktree не совпала с запрошенной — ошибка и откат', () => {
  const { work } = launchRepo([{ id: '1' }])
  git(work, 'branch', 'other')
  const runner = launchRunner({ git: (args, cwd) => args[0] === 'symbolic-ref' && cwd !== work ? { code: 0, stdout: 'other\n', stderr: '' } : undefined })

  const res = launchSteps(work, { roadmap: 'rm', ids: ['1'], backend: 'git', run: runner.run, config: {} })

  assert.equal(res.result, 'blocked')
  assert.equal(existsSync(sibling(work, '1')), false)
  assert.equal(git(work, 'branch', '--list', 'KEY-1'), '')
  assert.notEqual(git(work, 'branch', '--list', 'other'), '')
  assert.deepEqual(registered(work), [])
})

for (const backend of ['git', 'orca'] as const) {
  test(`PL-U37: ${backend}: успех без worktree второго шага — ошибка, первый откатан`, () => {
    const { work } = launchRepo([{ id: '1' }, { id: '2' }])
    const runner = launchRunner({
      orca: orcaStub(work, { create: args => flagValue(args, '--name') === 'rm-2' ? orcaCreate(work, { missing: true })(args) : orcaCreate(work)(args) }),
      git: args => args[0] === 'worktree' && args[1] === 'add' && args.some(arg => arg.endsWith('-rm-2')) ? { code: 0, stdout: '', stderr: '' } : undefined,
    })

    const res = launchSteps(work, { roadmap: 'rm', ids: ['1', '2'], backend, run: runner.run, config: { agent: 'claude' } })

    assert.equal(res.result, 'blocked')
    assert.deepEqual(registered(work), [])
    if (backend === 'git') {
      assert.equal(existsSync(sibling(work, '1')), false)
      assert.equal(git(work, 'branch', '--list', 'KEY-1'), '')
    } else {
      assert.deepEqual(removed(runner.calls).map(call => flagValue(call.args, '--worktree')), [`path:${orcaPath(work, '2')}`, `path:${orcaPath(work, '1')}`])
      assert.equal(existsSync(orcaPath(work, '1')), false)
      assert.equal(git(work, 'branch', '--list', 'KEY-1'), '')
    }
  })
}

test('PL-U38: сбой на втором шаге откатывает первый; агент не запускался', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])
  let recordedWhenSecondStarted = -1

  const { runner, res } = orcaLaunch(work, args => {
    if (flagValue(args, '--name') !== 'rm-2') return orcaCreate(work)(args)
    recordedWhenSecondStarted = registered(work).length
    return { code: 1, stdout: '', stderr: 'boom' }
  }, ['1', '2'])

  assert.equal(recordedWhenSecondStarted, 0)
  assert.equal(agentLaunches(runner.calls).length, 0)
  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /boom/)
  assert.deepEqual(removed(runner.calls).map(call => flagValue(call.args, '--worktree')), [`path:${orcaPath(work, '1')}`])
  assert.equal(existsSync(orcaPath(work, '1')), false)
  assert.deepEqual(registered(work), [])
})

test('PL-U39: worktree создан, а сессия агента не запустилась — ошибка шага', () => {
  const { work } = launchRepo([{ id: '1' }])

  const { runner, res } = orcaLaunch(work, orcaCreate(work), ['1'], ['1'])

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /агент не стартовал/)
  assert.equal(removed(runner.calls).length, 1)
  assert.equal(existsSync(orcaPath(work, '1')), false)
  assert.deepEqual(registered(work), [])
})

test('PL-U68: сбой запуска агента второго шага — первый остаётся, второй откатан', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])

  const { runner, res } = orcaLaunch(work, orcaCreate(work), ['1', '2'], ['2'])

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /Запущены: 1; откатаны: 2/)
  assert.equal(existsSync(orcaPath(work, '1')), true)
  assert.equal(existsSync(orcaPath(work, '2')), false)
  assert.deepEqual(registered(work).map(entry => entry.id), ['1'])
  assert.deepEqual(removed(runner.calls).map(call => flagValue(call.args, '--worktree')), [`path:${orcaPath(work, '2')}`])
  assert.equal(git(work, 'branch', '--list', 'KEY-2'), '')
})

test('PL-U49: launch --forget снимает запись и не трогает worktree и ветку', () => {
  const { work } = launchRepo([{ id: '1' }])
  const runner = launchRunner()
  assert.equal(launchSteps(work, { roadmap: 'rm', ids: ['1'], backend: 'git', run: runner.run, config: {} }).result, 'ok')
  const worktrees = git(work, 'worktree', 'list')
  const branches = git(work, 'branch', '--list')
  const mark = runner.calls.length

  const res = forgetLaunch(work, { roadmap: 'rm', id: '1', run: runner.run })

  assert.equal(res.result, 'ok')
  assert.deepEqual(registered(work), [])
  assert.equal(git(work, 'worktree', 'list'), worktrees)
  assert.equal(git(work, 'branch', '--list'), branches)
  assert.deepEqual(runner.calls.slice(mark).filter(call => call.args.includes('remove') || call.args.includes('-D') || call.command === 'orca'), [])
  assert.ok('error' in parseArgs(['launch', '--forget', '1', '--roadmap', 'rm', '--dry-run']))
  assert.ok('error' in parseArgs(['launch', '2', '--forget', '1', '--roadmap', 'rm']))
})

test('PL-U50: --forget для шага без записи — отказ', () => {
  const { work } = launchRepo([{ id: '1' }])

  const res = forgetLaunch(work, { roadmap: 'rm', id: '1', run: launchRunner().run })

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /нет записи запуска/)
})

test('PL-U51: конкурентная запись реестра не теряет чужую запись', () => {
  for (const existing of [false, true]) {
    const { work } = launchRepo([{ id: '1' }, { id: '2' }, { id: '3' }])
    const runner = launchRunner()
    const file = launchesFile(runner.run, work)
    const own = { roadmap: 'rm', id: '3', branch: 'KEY-3', path: '/y', backend: 'git', launchedAt: 't' }
    const foreign = { roadmap: 'rm', id: '2', branch: 'KEY-2', path: '/x', backend: 'git', launchedAt: 't' }
    if (existing) writeFileSync(file, `${JSON.stringify([own], null, 2)}\n`)
    const hooks = { beforeRegistryWrite: () => writeFileSync(file, `${JSON.stringify(existing ? [own, foreign] : [foreign], null, 2)}\n`) }

    const res = launchSteps(work, { roadmap: 'rm', ids: ['1'], backend: 'git', run: runner.run, config: {}, hooks })

    assert.equal(res.result, 'blocked', existing ? 'реестр уже есть' : 'реестра нет')
    assert.match(reasonOf(res), /повторите/)
    assert.deepEqual(readLaunches(file), existing ? [own, foreign] : [foreign])
    assert.equal(existsSync(sibling(work, '1')), false)
  }

  const { work } = launchRepo([{ id: '1' }])
  const duplicate = { roadmap: 'rm', id: '1', branch: 'OTHER-1', path: '/z', backend: 'git', launchedAt: 't' }
  let file = ''
  const raced = launchRunner({
    git: args => {
      if (args[0] === 'rev-parse' && args.includes('refs/heads/KEY-1')) writeFileSync(file, `${JSON.stringify([duplicate], null, 2)}\n`)
      return undefined
    },
  })
  file = launchesFile(raced.run, work)

  const res = launchSteps(work, { roadmap: 'rm', ids: ['1'], backend: 'git', run: raced.run, config: {} })

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /уже записан другим запуском/)
  assert.deepEqual(readLaunches(file), [duplicate])
  assert.equal(existsSync(sibling(work, '1')), false)
})
