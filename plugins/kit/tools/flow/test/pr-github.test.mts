import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createLookup } from '../src/pr.mts'
import type { PrRunner } from '../src/pr.mts'
import { initTestRepository, tempRoot } from './support.mts'

const URL = 'https://github.com/o/r/pull/42'

function repository(origin = 'git@github.com:o/r.git'): string {
  const root = tempRoot()
  initTestRepository(root)
  writeFileSync(join(root, '.git', 'config'), `[remote "origin"]\n\turl = ${origin}\n`)
  return root
}

function runner(stdout: string, status = 0, error?: Error, stderr = status ? 'нет авторизации' : '') {
  const calls: { command: string; args: string[]; cwd: string }[] = []
  const run: PrRunner = (command, args, cwd) => {
    calls.push({ command, args, cwd })
    return { status, stdout, stderr, error }
  }
  return { run, calls }
}

const ghAnswer = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ state: 'OPEN', headRefName: 'feature', isCrossRepository: false, url: URL, ...over })

test('U1: для github.com запускается gh с полным адресом репозитория из origin', () => {
  for (const origin of ['git@github.com:o/r.git', 'https://github.com/o/r', 'ssh://git@github.com/o/r.git', 'http://github.com/o/r.git', 'git://github.com/o/r.git']) {
    const gh = runner(ghAnswer())
    const root = repository(origin)

    assert.deepEqual(createLookup(gh.run)(root, 42), { state: 'open', merged: false, headRef: 'feature', fromFork: false, url: URL })
    assert.deepEqual(gh.calls, [{ command: 'gh', args: ['pr', 'view', '42', '--repo', 'github.com/o/r', '--json', 'state,headRefName,isCrossRepository,url'], cwd: root }])
  }
})

test('U2: слитый PR из форка — closed, merged, fromFork', () => {
  const found = createLookup(runner(ghAnswer({ state: 'MERGED', isCrossRepository: true })).run)(repository(), 42)

  assert.deepEqual(found, { state: 'closed', merged: true, headRef: 'feature', fromFork: true, url: URL })
})

test('U3: на другом хосте запускается CLI Forgejo', () => {
  const forgejo = runner(JSON.stringify({ state: 'open', merged: false, headRef: 'feature', fromFork: false, url: 'https://forgejo.example/o/r/pulls/42' }))

  const root = repository('git@forgejo.example:o/r.git')

  const found = createLookup(forgejo.run)(root, 42)

  assert.deepEqual(found, { state: 'open', merged: false, headRef: 'feature', fromFork: false, url: 'https://forgejo.example/o/r/pulls/42' })
  const cli = fileURLToPath(new globalThis.URL('../../forgejo/cli/main.mts', import.meta.url))
  assert.deepEqual(forgejo.calls, [{ command: process.execPath, args: [cli, 'pr', 'get', '42'], cwd: root }])
})

test('U4: сбой gh и неполные данные дают ошибку с причиной', () => {
  const root = repository()
  const failures: [ReturnType<typeof runner>, RegExp][] = [
    [runner('', 1), /нет авторизации/],
    [runner('', 0, new Error('spawn gh ENOENT')), /ENOENT/],
    [runner('не json'), /некорректный JSON/],
    [runner(ghAnswer({ headRefName: undefined })), /неполные данные/],
    [runner(ghAnswer({ url: undefined })), /неполные данные/],
    [runner(ghAnswer({ headRefName: '' })), /неполные данные/],
    [runner(ghAnswer({ state: 'DRAFT' })), /неполные данные/],
    [runner(ghAnswer({ isCrossRepository: 'no' })), /неполные данные/],
    [runner('', 2, undefined, ''), /gh завершился с кодом 2/],
  ]

  for (const [gh, reason] of failures) {
    const found = createLookup(gh.run)(root, 42)
    assert.ok('error' in found)
    assert.match(found.error, reason)
    assert.deepEqual(gh.calls.map(call => call.command), ['gh'])
  }
})
