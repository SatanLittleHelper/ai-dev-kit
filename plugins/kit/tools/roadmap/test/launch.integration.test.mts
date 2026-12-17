import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { run as runCli } from '../cli/run.mts'
import { launchSteps } from '../src/launch.mts'
import { launchesFile, readLaunches } from '../src/launches.mts'
import { statusOf } from '../src/status.mts'
import { commitAll, git, launchRepo, launchRunner, read, tempDir, write } from './support.mts'

const sibling = (work: string, id: string): string => join(dirname(work), `${basename(work)}-rm-${id}`)
const registered = (work: string) => readLaunches(launchesFile(launchRunner().run, work))

test('PL-I2: launch --backend git из связанного worktree создаёт worktree от свежего origin, не двигая локальную основную ветку', () => {
  const { work, origin } = launchRepo([{ id: '1' }, { id: '2' }, { id: '3' }])
  const c1 = git(work, 'rev-parse', 'HEAD')
  const linked = join(dirname(work), 'linked')
  git(work, 'worktree', 'add', '-q', linked, '-b', 'linked-branch')
  const other = tempDir()
  git(other, 'clone', '-q', origin, '.')
  git(other, 'config', 'user.email', 't@example.com')
  git(other, 'config', 'user.name', 'T')
  write(other, 'second.txt', 'c2')
  commitAll(other, 'c2')
  git(other, 'push', '-q', 'origin', 'trunk')
  git(work, 'fetch', '-q', 'origin')
  const c2 = git(work, 'rev-parse', 'origin/trunk')
  write(other, 'third.txt', 'c3')
  commitAll(other, 'c3')
  git(other, 'push', '-q', 'origin', 'trunk')
  const c3 = git(other, 'rev-parse', 'HEAD')
  assert.equal(new Set([c1, c2, c3]).size, 3)

  const res = launchSteps(linked, { roadmap: 'rm', ids: ['1', '2', '3'], backend: 'git', run: launchRunner().run, config: {} })

  assert.equal(res.result, 'ok')
  for (const id of ['1', '2', '3']) assert.equal(git(sibling(work, id), 'rev-parse', 'HEAD'), c3)
  assert.equal(git(work, 'rev-parse', 'trunk'), c1)
  assert.equal(git(work, 'rev-parse', 'origin/trunk'), c3)
  assert.equal(registered(work).length, 3)
})

test('PL-I3: реестр общий для всех worktree', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])
  assert.equal(launchSteps(work, { roadmap: 'rm', ids: ['1'], backend: 'git', run: launchRunner().run, config: {} }).result, 'ok')

  const status = statusOf(sibling(work, '1'), { run: launchRunner().run, env: {} })

  assert.equal(status.result === 'ok' ? status.roadmaps[0].steps.find(step => step.id === '1')?.status : undefined, 'in-flight')
  assert.equal(status.result === 'ok' ? status.roadmaps[0].steps.find(step => step.id === '2')?.status : undefined, 'ready')
})

test('PL-I4: сбой создания второго worktree физически откатывает первый', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])
  let adds = 0
  const atFailure = { directory: false, listed: false, branch: false }
  const runner = launchRunner({
    git: args => {
      if (args[0] !== 'worktree' || args[1] !== 'add') return undefined
      adds += 1
      if (adds < 2) return undefined
      atFailure.directory = existsSync(sibling(work, '1'))
      atFailure.listed = git(work, 'worktree', 'list').includes(sibling(work, '1'))
      atFailure.branch = git(work, 'branch', '--list', 'KEY-1') !== ''
      return { code: 128, stdout: '', stderr: 'fatal: simulated failure' }
    },
  })

  const res = launchSteps(work, { roadmap: 'rm', ids: ['1', '2'], backend: 'git', run: runner.run, config: {} })

  assert.deepEqual(atFailure, { directory: true, listed: true, branch: true })
  assert.equal(res.result, 'blocked')
  assert.match(res.result === 'blocked' ? res.reason ?? '' : '', /Шаг 2: git worktree add: .*simulated failure/)
  assert.equal(existsSync(sibling(work, '1')), false)
  assert.equal(git(work, 'worktree', 'list').split('\n').length, 1)
  assert.equal(git(work, 'branch', '--list', 'KEY-1'), '')
  assert.deepEqual(registered(work), [])
})

test('PL-I5: ключ из launch --ticket доходит до pick в созданной ветке через промпт и штатный CLI', () => {
  const { work } = launchRepo([{ id: '2', jira: 'TBD' }])
  const runner = launchRunner()
  const res = launchSteps(work, { roadmap: 'rm', ids: ['2'], tickets: { '2': 'ACD-300' }, backend: 'git', run: runner.run, config: {} })
  assert.equal(res.result, 'ok')
  if (res.result !== 'ok') return
  const [step] = res.steps
  const path = step.path ?? ''
  const key = /--ticket ([A-Z][A-Z0-9_]*-\d+)/.exec(step.prompt)?.[1]
  assert.equal(key, 'ACD-300')

  let out = ''
  runCli(['pick', '2', '--roadmap', 'rm', '--step-slug', 'core', '--ticket', key ?? '', '--text'], { cwd: path, out: text => { out += text }, runner: runner.run })

  assert.equal(git(path, 'branch', '--show-current'), 'ACD-300')
  assert.equal(JSON.parse(read(path, 'docs/rm/roadmap-state.json')).steps[0].ticket, 'ACD-300')
  assert.match(read(path, 'docs/rm/2026-12-01-rm-roadmap.md'), /\(Jira: ACD-300\)/)
  assert.match(out, /flow start ACD-300 --step-dir docs\/rm\/steps\/core/)
})

test('PL-I6: запуск с --no-ticket доходит до pick без ключа и даёт flow start --no-tracker', () => {
  const { work } = launchRepo([{ id: '2', jira: 'TBD' }])
  const runner = launchRunner()
  const res = launchSteps(work, { roadmap: 'rm', ids: ['2'], noTicket: true, backend: 'git', run: runner.run, config: {} })
  assert.equal(res.result, 'ok')
  if (res.result !== 'ok') return
  const [step] = res.steps
  const path = step.path ?? ''
  assert.equal(step.branch, 'rm-2')

  let out = ''
  runCli(['pick', '2', '--roadmap', 'rm', '--step-slug', 'core', '--text'], { cwd: path, out: text => { out += text }, runner: runner.run })

  assert.equal(git(path, 'branch', '--show-current'), 'rm-2')
  assert.equal(JSON.parse(read(path, 'docs/rm/roadmap-state.json')).steps[0].ticket, 'TBD')
  assert.match(out, /flow start 2 --step-dir docs\/rm\/steps\/core --no-tracker/)
})
