import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative as pathRelative } from 'node:path'
import { test } from 'node:test'
import { run as runCli } from '../cli/run.mts'
import { launchSteps } from '../src/launch.mts'
import type { LaunchOptions } from '../src/launch.mts'
import { launchesFile, readLaunches } from '../src/launches.mts'
import { commitAll, git, launchRepo, launchRunner, pushAll, tempDir } from './support.mts'
import type { RunnerCall } from './support.mts'

const launch = (work: string, ids: string[], options: Partial<LaunchOptions> = {}, runner = launchRunner()) =>
  ({ res: launchSteps(work, { roadmap: 'rm', ids, run: runner.run, config: {}, backend: 'git', ...options }), calls: runner.calls })
const reasonOf = (res: { result: string; reason?: string }): string => res.result === 'blocked' ? res.reason ?? '' : ''
const registered = (work: string) => readLaunches(launchesFile(launchRunner().run, work))
const sibling = (work: string, id: string): string => join(dirname(work), `${basename(work)}-rm-${id}`)
const added = (calls: RunnerCall[]): RunnerCall[] => calls.filter(call => call.command === 'git' && call.args[0] === 'worktree' && call.args[1] === 'add')

test('PL-U11: launch --roadmap берёт шаги только указанного роадмапа', () => {
  const { work } = launchRepo([{ id: '1' }], { other: [{ id: '1', checked: true, jira: 'OTH-1' }] })

  const { res } = launch(work, ['1'])

  assert.equal(res.result, 'ok')
  assert.deepEqual(registered(work).map(entry => [entry.roadmap, entry.id, entry.branch]), [['rm', '1', 'KEY-1']])
})

test('PL-U17: пути с общим текстовым префиксом, но разными каталогами не пересекаются', () => {
  const { work } = launchRepo([{ id: '1', touches: ['libs/ui-kit/input'] }, { id: '2', touches: ['libs/ui-kit/input-mask'] }])

  const { res } = launch(work, ['1', '2'])

  assert.equal(res.result, 'ok')
})

test('PL-U18: --confirm-overlap разрешает запуск при пересечении', () => {
  const { work } = launchRepo([{ id: '1', touches: ['apps/web/x'] }, { id: '2', touches: ['apps/web/x'] }])

  const { res } = launch(work, ['1', '2'], { confirmOverlap: true })

  assert.equal(res.result, 'ok')
  assert.equal(res.result === 'ok' ? res.overlaps.length : 0, 1)
  assert.equal(registered(work).length, 2)
})

test('PL-U19: шаг без touches не участвует в проверке пересечений', () => {
  const { work } = launchRepo([{ id: '1', touches: ['apps/web/x'] }, { id: '2' }])

  const { res } = launch(work, ['1', '2'])

  assert.equal(res.result, 'ok')
  assert.deepEqual(res.result === 'ok' ? res.overlaps : null, [])
})

test('PL-U25: git-бэкенд создаёт ветку от origin в каталоге-соседе основного чекаута', () => {
  const { work } = launchRepo([{ id: '1' }])
  const linked = join(dirname(work), 'linked')
  git(work, 'worktree', 'add', '-q', linked, '-b', 'linked-branch')

  const { res } = launch(linked, ['1'])

  assert.equal(res.result, 'ok')
  const path = sibling(work, '1')
  assert.equal(res.result === 'ok' ? res.steps[0].path : undefined, path)
  assert.equal(git(path, 'rev-parse', 'HEAD'), git(work, 'rev-parse', 'origin/trunk'))
  assert.equal(git(path, 'branch', '--show-current'), 'KEY-1')
})

test('PL-U26: --dir меняет родительский каталог; относительный путь считается от корня репозитория', () => {
  const { work } = launchRepo([{ id: '1' }])
  const dir = tempDir()

  const { res } = launch(work, ['1'], { dir })

  assert.equal(res.result === 'ok' ? res.steps[0].path : undefined, join(dir, `${basename(work)}-rm-1`))

  const second = launchRepo([{ id: '1' }])
  const target = tempDir()

  const relative = launch(second.work, ['1'], { dir: pathRelative(second.work, target) })

  assert.equal(relative.res.result === 'ok' ? relative.res.steps[0].path : undefined, join(target, `${basename(second.work)}-rm-1`))
})

test('PL-U27: git: ответ содержит ветку, путь, бэкенд и строку запуска агента; сессия не стартует', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])
  const runner = launchRunner()

  const { res } = launch(work, ['1', '2'], {}, runner)

  assert.equal(res.result, 'ok')
  if (res.result !== 'ok') return
  for (const step of res.steps) {
    assert.equal(step.backend, 'git')
    assert.ok(step.path && existsSync(step.path))
    assert.ok(step.command?.includes(step.path ?? '-'), step.command)
    assert.ok(step.command?.includes(step.prompt), step.command)
  }
  assert.deepEqual(runner.calls.filter(call => call.command !== 'git' && call.command !== 'gh'), [])

  const second = launchRepo([{ id: '1' }])
  let out = ''
  runCli(['launch', '1', '--roadmap', 'rm', '--backend', 'git', '--text'], { cwd: second.work, out: text => { out += text }, runner: launchRunner().run })
  assert.match(out, /Бэкенд: git/)
  assert.match(out, /Шаг 1: ветка KEY-1, /)
  assert.match(out, /cd .*-rm-1/)
})

test('PL-U33: существующая ветка — отказ до создания', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])
  git(work, 'branch', 'KEY-2')

  const { res, calls } = launch(work, ['1', '2'])

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /ветка KEY-2 уже существует/)
  assert.equal(added(calls).length, 0)
  assert.equal(existsSync(sibling(work, '1')), false)
})

test('PL-U34: существующий каталог в git-режиме — отказ', () => {
  const { work } = launchRepo([{ id: '1' }])
  mkdirSync(sibling(work, '1'))

  const { res, calls } = launch(work, ['1'])

  assert.equal(res.result, 'blocked')
  assert.match(reasonOf(res), /каталог .* уже существует/)
  assert.equal(added(calls).length, 0)
})

test('PL-U42: перед созданием выполняется git fetch, ветки строятся от origin', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])

  const { res, calls } = launch(work, ['1', '2'])

  assert.equal(res.result, 'ok')
  const fetchAt = calls.findIndex(call => call.command === 'git' && call.args[0] === 'fetch')
  const firstAdd = calls.findIndex(call => call.command === 'git' && call.args[0] === 'worktree' && call.args[1] === 'add')
  assert.ok(fetchAt >= 0 && fetchAt < firstAdd)
  assert.ok(added(calls).every(call => call.args.includes('refs/remotes/origin/trunk')))
  assert.deepEqual(calls.filter(call => call.command === 'git' && ['checkout', 'merge', 'reset', 'switch'].includes(call.args[0])), [])
})

function withPlans(planPath: string | null, testPlanPath: string | null, ignored = true): string {
  const { work } = launchRepo([{ id: '1' }])
  const file = join(work, 'docs/rm/roadmap-state.json')
  const state = JSON.parse(readFileSync(file, 'utf8'))
  Object.assign(state.steps[0], { stepFolder: 'docs/rm/steps/a/', planPath, testPlanPath })
  writeFileSync(file, JSON.stringify(state))
  if (ignored) writeFileSync(join(work, '.gitignore'), 'docs/*/steps/*/*.md\n')
  commitAll(work, 'plans')
  pushAll(work)
  mkdirSync(join(work, 'docs/rm/steps/a'), { recursive: true })
  return work
}

test('I5: локальные план и тест-план есть в новом worktree', () => {
  const work = withPlans('docs/rm/steps/a/plan.md', 'docs/rm/steps/a/tests.md')
  writeFileSync(join(work, 'docs/rm/steps/a/plan.md'), 'план')
  writeFileSync(join(work, 'docs/rm/steps/a/tests.md'), 'тесты')
  assert.equal(launch(work, ['1']).res.result, 'ok')
  assert.equal(readFileSync(join(sibling(work, '1'), 'docs/rm/steps/a/plan.md'), 'utf8'), 'план')
  assert.equal(readFileSync(join(sibling(work, '1'), 'docs/rm/steps/a/tests.md'), 'utf8'), 'тесты')
})

test('I6: без файлов планов launch проходит', () => {
  for (const path of [null, 'docs/rm/steps/a/plan.md']) {
    const work = withPlans(path, null)
    assert.equal(launch(work, ['1']).res.result, 'ok')
  }
})

test('U11: путь вне папки шага и ссылка не копируются', () => {
  const work = withPlans('outside.md', 'docs/rm/steps/a/link.md')
  writeFileSync(join(work, 'outside.md'), 'x')
  symlinkSync(join(work, 'outside.md'), join(work, 'docs/rm/steps/a/link.md'))
  const { res } = launch(work, ['1'])
  assert.equal(res.result, 'ok')
  assert.equal(existsSync(join(sibling(work, '1'), 'outside.md')), false)
  assert.equal(existsSync(join(sibling(work, '1'), 'docs/rm/steps/a/link.md')), false)
  assert.equal(res.result === 'ok' && res.warnings?.length, 2)
})

test('план не копируется, если в базовой ветке он не игнорируется', () => {
  const work = withPlans('docs/rm/steps/a/plan.md', null, false)
  writeFileSync(join(work, 'docs/rm/steps/a/plan.md'), 'план')
  const { res } = launch(work, ['1'])
  assert.equal(res.result, 'ok')
  assert.equal(existsSync(join(sibling(work, '1'), 'docs/rm/steps/a/plan.md')), false)
  assert.match(res.result === 'ok' ? res.warnings?.join() ?? '' : '', /gitignore/)
})
