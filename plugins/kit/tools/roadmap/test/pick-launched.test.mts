import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pickStep } from '../src/pick.mts'
import { addWorktree, git, launchRepo, launchRunner, read, recordLaunch } from './support.mts'

const branches = (root: string): string[] => git(root, 'branch', '--format=%(refname:short)').split('\n').sort()
const pick = (root: string, id: string, options: Partial<Parameters<typeof pickStep>[2]> = {}) =>
  pickStep(root, id, { run: launchRunner().run, env: {}, stepSlug: 'core', ...options })

function launched(work: string, id: string, roadmap: string, branch: string): string {
  const path = addWorktree(work, branch)
  recordLaunch(work, { id, branch, path }, roadmap)
  return path
}

test('PL-U52: в ветке, совпадающей с записью реестра, pick не создаёт ветку и продолжает', () => {
  const { work } = launchRepo([{ id: '1', jira: 'TBD' }], { other: [{ id: '9' }] })
  const path = launched(work, '1', 'rm', 'ACD-300')
  const before = branches(work)

  const res = pick(path, '1', { roadmap: 'rm', ticket: 'ACD-300' })

  assert.equal(res.result, 'ok')
  assert.equal(git(path, 'branch', '--show-current'), 'ACD-300')
  assert.deepEqual(branches(work), before)
  assert.equal((res as { isolated?: boolean }).isolated, true)
  const state = JSON.parse(read(path, 'docs/rm/roadmap-state.json')).steps[0]
  assert.deepEqual([state.stepFolder, state.ticket], ['docs/rm/steps/core/', 'ACD-300'])
  assert.match(read(path, 'docs/rm/2026-12-01-rm-roadmap.md'), /\(Jira: ACD-300\)/)
  assert.equal((res as { flowCommand?: string }).flowCommand, 'flow start ACD-300 --step-dir docs/rm/steps/core')
})

test('PL-U53: в чужой ветке pick отказывает для шага in-flight (локально)', () => {
  const { work } = launchRepo([{ id: '1' }])
  launched(work, '1', 'rm', 'KEY-1')

  const res = pick(work, '1', { roadmap: 'rm', branch: 'other' })

  assert.equal(res.result, 'blocked')
  assert.match(res.result === 'blocked' ? res.reason ?? '' : '', /локально в ветке KEY-1/)
  assert.equal(git(work, 'branch', '--show-current'), 'trunk')
})

test('PL-U55: pick ищет запись реестра по роадмапу и шагу вместе', () => {
  const { work } = launchRepo([{ id: '1' }], { other: [{ id: '1', jira: 'OTH-1' }] })
  launched(work, '1', 'rm', 'KEY-1')
  const otherPath = launched(work, '1', 'other', 'OTH-1')

  const res = pick(otherPath, '1', { roadmap: 'rm' })

  assert.equal(res.result, 'blocked')
  assert.match(res.result === 'blocked' ? res.reason ?? '' : '', /KEY-1/)
  assert.equal(git(otherPath, 'branch', '--show-current'), 'OTH-1')
})
