import assert from 'node:assert/strict'
import { test } from 'node:test'
import { run } from '../cli/run.mts'
import { fakeProvider } from './fake.mts'
import { comment, pull } from './helpers.mts'

const ROOT = '/repo'
const MARKS = `${ROOT}/tmp/time/pr-3.jsonl`
const merged = pull({ number: 3, author: 'me', headRef: 'ABC-1-fix', state: 'closed', merged: true, createdAt: '2026-12-24T07:00:00Z', mergedAt: '2026-12-24T13:00:00Z' })

function harness() {
  const files: Record<string, string> = { '.claude/dev-conventions.json': JSON.stringify({ jira: { worklog: { enabled: true } } }) }
  const out: string[] = []
  const fake = fakeProvider({
    me: 'me',
    pulls: [merged, pull({ number: 4, author: 'me', headRef: 'ABC-1-second' }), pull({ number: 5, author: 'me', headRef: 'ABC-10-other' })],
    threads: { 3: { threads: [], general: [comment({ author: 'me', createdAt: '2026-12-24T09:00:00Z' }), comment({ author: 'alice', createdAt: '2026-12-24T10:00:00Z' })] } },
    commitList: { 3: [{ author: 'me', date: '2026-12-24T06:00:00Z' }, { author: 'me', date: '2026-12-24T08:30:00Z' }] },
  })
  const io = {
    env: (name: string) => (name === 'FORGEJO_TOKEN' ? 'SECRET' : undefined),
    remoteUrl: () => 'git@git.example.org:team/app.git',
    readFile: (path: string) => { if (!(path in files)) throw new Error('ENOENT'); return files[path] },
    writeFile: (path: string, text: string) => { files[path] = text },
    git: () => ({ code: 0, stdout: `${ROOT}/.git\n` }),
    now: () => new Date('2026-12-24T08:00:00Z'),
    out: (text: string) => { out.push(text) },
    err: () => {},
    createProvider: () => fake,
  }
  return { files, out, exec: (...argv: string[]) => run(argv, io) }
}

test('разбор замечаний оставляет отметку в основном чекауте', async () => {
  const h = harness()
  assert.equal(await h.exec('pr', 'threads', '3'), 0)
  assert.equal(h.files[MARKS], '{"at":"2026-12-24T08:00:00.000Z"}\n')
})

test('без включённого worklog отметки не пишутся', async () => {
  const h = harness()
  delete h.files['.claude/dev-conventions.json']
  assert.equal(await h.exec('pr', 'threads', '3'), 0)
  assert.equal(h.files[MARKS], undefined)
})

test('timeline: только PR задачи, свои события внутри срока PR, открытые отдельно', async () => {
  const h = harness()
  h.files[MARKS] = '{"at":"2026-12-24T08:00:00.000Z"}\n'
  assert.equal(await h.exec('pr', 'timeline', '--key', 'ABC-1'), 0)
  assert.deepEqual(JSON.parse(h.out.join('\n')), {
    key: 'ABC-1',
    pulls: [{ number: 3, createdAt: '2026-12-24T07:00:00Z', mergedAt: '2026-12-24T13:00:00Z', events: ['2026-12-24T08:00:00.000Z', '2026-12-24T08:30:00Z', '2026-12-24T09:00:00Z'] }],
    open: [4],
  })
})
