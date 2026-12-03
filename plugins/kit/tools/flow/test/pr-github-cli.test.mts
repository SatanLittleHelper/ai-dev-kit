import assert from 'node:assert/strict'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { run } from '../cli/run.mts'
import { canonicalPrUrl } from '../src/pr.mts'
import { begin, closeThrough, initTestRepository, readStateFile, stageOf, tempRoot } from './support.mts'

const URL = 'https://github.com/o/r/pull/42'

function repository(origin = 'git@github.com:o/r.git'): string {
  const root = tempRoot()
  initTestRepository(root)
  writeFileSync(join(root, '.git', 'config'), `[remote "origin"]\n\turl = ${origin}\n`)
  return root
}

const ghAnswer = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ state: 'OPEN', headRefName: 'feature', isCrossRepository: false, url: URL, ...over })

// Задача у стадии pr на ветке feature.
function atPr(): string {
  const root = repository()
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/feature\n')
  begin(root)
  closeThrough(root, 'A1', 'review')
  return root
}

// Подставной gh в PATH: пишет аргументы в файл и отвечает заданным JSON или падает.
function fakeGh(answer: string | null) {
  const dir = tempRoot()
  const log = join(dir, 'args')
  const body = answer === null ? 'echo "нет авторизации" >&2; exit 1' : `printf '%s' '${answer}'`
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\nprintf '%s ' "$@" > '${log}'\n${body}\n`)
  chmodSync(join(dir, 'gh'), 0o755)
  return { dir, args: () => readFileSync(log, 'utf8') }
}

function withEnv<T>(env: Record<string, string>, action: () => T): T {
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  Object.assign(process.env, env)
  try {
    return action()
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function doneThroughGh(root: string, answer: string | null) {
  const gh = fakeGh(answer)
  const env = {
    PATH: `${gh.dir}:${process.env.PATH}`,
    GH_REPO: 'other/repo',
    GH_HOST: 'example.invalid',
    FORGEJO_TOKEN: '',
    GITEA_TOKEN: '',
  }
  let text = ''
  const code = withEnv(env, () => run(['done', 'pr', '--task', 'A1', '--evidence', URL], { cwd: root, out: chunk => { text += chunk } }))
  return { code, response: JSON.parse(text) as { result: string; reason?: string }, gh }
}

test('U10: flow done pr на GitHub закрывает стадию через gh', () => {
  const root = atPr()

  const { code, response, gh } = doneThroughGh(root, ghAnswer())

  assert.deepEqual([code, response.result], [0, 'ok'])
  assert.equal(stageOf(readStateFile(root, 'A1'), 'pr')?.status, 'done')
  assert.match(gh.args(), /^pr view 42 --repo github\.com\/o\/r /)
})

test('U11: сбой gh, закрытый и слитый PR не закрывают стадию', async t => {
  const cases: [string, string | null, RegExp][] = [
    ['сбой gh', null, /нет авторизации/],
    ['закрытый PR', ghAnswer({ state: 'CLOSED' }), /не открыт/],
    ['слитый PR', ghAnswer({ state: 'MERGED' }), /не открыт/],
  ]
  for (const [name, answer, reason] of cases) {
    await t.test(name, () => {
      const root = atPr()

      const { code, response, gh } = doneThroughGh(root, answer)

      assert.deepEqual([code, response.result], [1, 'blocked'])
      assert.match(response.reason ?? '', reason)
      assert.match(gh.args(), /^pr view 42 /)
      assert.equal(stageOf(readStateFile(root, 'A1'), 'pr')?.status, 'pending')
    })
  }
})

test('U13: формы pull и pulls равны, владелец с именем pull не подменяется', () => {
  assert.equal(canonicalPrUrl(URL), canonicalPrUrl('https://github.com/o/r/pulls/42/'))
  assert.notEqual(canonicalPrUrl('https://github.com/pull/project/pull/42'), canonicalPrUrl('https://github.com/pulls/project/pull/42'))
})
