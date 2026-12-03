import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { closeStep } from '../src/close.mts'
import { processRunner } from '../src/git.mts'
import { pickStep } from '../src/pick.mts'
import type { Runner } from '../src/types.mts'
import { closeRepo, flowStub, git, okTime, snapshot, taskWith } from './support.mts'

// В linked worktree git-dir лежит вне рабочей папки, поэтому путь берётся абсолютным.
const markerOf = (root: string): string => join(git(root, 'rev-parse', '--absolute-git-dir'), 'roadmap-isolation')

function twoWorktrees() {
  const { root, hashes } = closeRepo({ withOrigin: true, otherRoadmap: true })
  const second = join(dirname(root), `${basename(root)}-second`)
  git(root, 'worktree', 'add', '-q', '-b', 'second', second)
  return { root, second, hashes, run: flowStub({ default: okTime(1, taskWith(hashes)) }) }
}

test('I14: маркер pick — в git-dir своего worktree; close снимает изоляцию только при совпадении', () => {
  const { root, second, run } = twoWorktrees()
  // pick и close выполняются в linked worktree; основной worktree не должен меняться
  assert.equal((pickStep(second, 'B1', { run, stepSlug: 'b1', branch: 'br-b1' })).result, 'ok')
  assert.ok(existsSync(markerOf(second)), 'pick не записал маркер изоляции')
  assert.equal(readFileSync(markerOf(second), 'utf8').trim(), git(second, 'sparse-checkout', 'list'))
  assert.equal(existsSync(markerOf(root)), false)
  assert.equal(existsSync(join(second, 'docs/other')), false) // чужой роадмап скрыт
  const mainBefore = snapshot(root)

  const before = snapshot(second)
  const preview = closeStep(second, 'B1', { roadmap: 'rm', dryRun: true, run })
  assert.equal(preview.result, 'ok')
  assert.match(JSON.stringify(preview.actions), /снять изоляцию/)
  assert.equal(snapshot(second), before)

  assert.equal((closeStep(second, 'B1', { roadmap: 'rm', run })).result, 'ok')
  assert.equal(existsSync(markerOf(second)), false)
  assert.equal(spawnSync('git', ['sparse-checkout', 'list'], { cwd: second, encoding: 'utf8' }).status !== 0 || git(second, 'sparse-checkout', 'list') === '', true)
  assert.equal(existsSync(join(second, 'docs/other')), true)
  assert.equal(snapshot(root), mainBefore) // основной worktree не затронут
})

test('I14: прерывание после снятия изоляции повторяется; сбой disable оставляет шаг повторяемым', () => {
  const { second, run } = twoWorktrees()
  assert.equal(pickStep(second, 'B1', { run, stepSlug: 'b1', branch: 'br-b1' }).result, 'ok')
  const failed = closeStep(second, 'B1', { roadmap: 'rm', run, hooks: { failAfter: 'isolation' } })
  assert.equal(failed.result, 'blocked')
  assert.equal(existsSync(markerOf(second)), false) // изоляция уже снята
  const retried = closeStep(second, 'B1', { roadmap: 'rm', run })
  assert.equal(retried.result, 'ok') // повтор: маркера и изоляции уже нет, шаг закрывается

  const refusing = twoWorktrees()
  assert.equal(pickStep(refusing.second, 'B1', { run: refusing.run, stepSlug: 'b1', branch: 'br-b1' }).result, 'ok')
  const noDisable: Runner = (command, args, options) => args[0] === 'sparse-checkout' && args[1] === 'disable' ? { code: 1, stdout: '', stderr: 'сбой' } : refusing.run(command, args, options)
  const refused = closeStep(refusing.second, 'B1', { roadmap: 'rm', run: noDisable })
  assert.equal(refused.result, 'blocked')
  assert.equal(existsSync(markerOf(refusing.second)), true) // маркер сохранён, повтор возможен
  assert.notEqual(JSON.parse(readFileSync(join(refusing.second, 'docs/rm/roadmap-state.json'), 'utf8')).steps[0].status, 'closed')
})

test('I14: сбой установки не пишет маркер; нет маркера, чужой список — изоляция остаётся с предупреждением', () => {
  const failing = closeRepo({ withOrigin: true, otherRoadmap: true })
  const broken: Runner = (command, args, options) => args[0] === 'sparse-checkout' && args[1] === 'set'
    ? { code: 1, stdout: '', stderr: 'сбой' }
    : processRunner(process.env)(command, args, options)
  assert.equal(pickStep(failing.root, 'B1', { run: broken, stepSlug: 'b1', branch: 'br-fail' }).result, 'blocked')
  assert.equal(existsSync(markerOf(failing.root)), false)

  const setups: Record<string, (root: string) => void> = {
    'маркера нет': root => { git(root, 'sparse-checkout', 'set', '--no-cone', '/*', '!/docs/other/') },
    'список изменён вручную': root => {
      pickStep(root, 'B1', { run: processRunner(process.env), stepSlug: 'b1', branch: 'br-edit' })
      git(root, 'sparse-checkout', 'set', '--no-cone', '/*', '!/docs/other/', '!/docs/extra/')
    },
  }
  for (const [name, setup] of Object.entries(setups)) {
    const { root, hashes } = closeRepo({ withOrigin: true, otherRoadmap: true })
    setup(root)
    const list = git(root, 'sparse-checkout', 'list')
    const result = closeStep(root, 'B1', { roadmap: 'rm', run: flowStub({ default: okTime(1, taskWith(hashes)) }) })
    assert.equal(result.result, 'ok', name)
    assert.ok(result.warnings?.some((text: string) => /Изоляция не снята/.test(text)), name)
    assert.equal(git(root, 'sparse-checkout', 'list'), list, name)
  }
})
