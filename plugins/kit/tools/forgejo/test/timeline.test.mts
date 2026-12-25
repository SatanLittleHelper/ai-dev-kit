import assert from 'node:assert/strict'
import { test } from 'node:test'
import { run } from '../cli/run.mts'
import { fakeProvider } from './fake.mts'
import { comment, pull } from './helpers.mts'

const ROOT = '/repo'
const merged = pull({ number: 3, author: 'me', headRef: 'ABC-1-fix', state: 'closed', merged: true, createdAt: '2026-12-24T07:00:00Z', mergedAt: '2026-12-24T13:00:00Z' })

function harness(data: { commitsError?: boolean; getPullError?: boolean } = {}) {
  const marked: string[] = []
  let pullRequests = 0
  const files: Record<string, string> = { '.claude/dev-conventions.json': JSON.stringify({ jira: { worklog: { enabled: true } } }) }
  const out: string[] = []
  const fake = fakeProvider({
    ...data,
    me: 'me',
    pulls: [merged, pull({ number: 4, author: 'me', headRef: 'ABC-1-second' }), pull({ number: 5, author: 'me', headRef: 'ABC-10-other' })],
    threads: { 3: { threads: [], general: [comment({ author: 'me', createdAt: '2026-12-24T09:00:00Z' }), comment({ author: 'alice', createdAt: '2026-12-24T10:00:00Z' })] } },
    commitList: { 3: [{ sha: 'a1', author: 'me', date: '2026-12-24T06:00:00Z' }, { sha: 'a2', author: 'me', date: '2026-12-24T08:30:00Z' }, { sha: 'a3', author: 'alice', date: '2026-12-24T08:40:00Z' }] },
  })
  const getPull = fake.getPull
  fake.getPull = async number => { pullRequests++; return getPull(number) }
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
    mark: (key: string) => { marked.push(key) },
  }
  return { files, out, marked, get pullRequests() { return pullRequests }, exec: (...argv: string[]) => run(argv, io) }
}

test('разбор замечаний ставит метку задачи PR', async () => {
  const h = harness()
  assert.equal(await h.exec('pr', 'threads', '3'), 0)
  assert.deepEqual(h.marked, ['ABC-1'])
})

test('создание PR ставит метку и при выключенном списании', async () => {
  const h = harness()
  delete h.files['.claude/dev-conventions.json']
  h.files['draft.json'] = JSON.stringify({ base: 'main', head: 'ABC-2', title: 'Заголовок', body: 'Текст' })
  assert.equal(await h.exec('pr', 'create', '--file', 'draft.json', '--confirm'), 0)
  assert.deepEqual(h.marked, ['ABC-2'])
})

test('ошибка получения ключа не меняет команду', async () => {
  const h = harness({ getPullError: true })
  assert.equal(await h.exec('pr', 'threads', '3'), 0)
  assert.deepEqual(h.marked, [])
  assert.equal(h.pullRequests, 1)
})

test('timeline без коммитов отдаёт null', async () => {
  const h = harness({ commitsError: true })
  assert.equal(await h.exec('pr', 'timeline', '--key', 'ABC-1'), 0)
  assert.equal(JSON.parse(h.out.join('\n')).pulls[0].commits, null)
})

test('timeline: только PR задачи, свои события внутри срока PR, открытые отдельно', async () => {
  const h = harness()
  assert.equal(await h.exec('pr', 'timeline', '--key', 'ABC-1'), 0)
  assert.deepEqual(JSON.parse(h.out.join('\n')), {
    key: 'ABC-1',
    pulls: [{ number: 3, createdAt: '2026-12-24T07:00:00Z', mergedAt: '2026-12-24T13:00:00Z', events: ['2026-12-24T08:30:00Z', '2026-12-24T09:00:00Z'], commits: [{ sha: 'a1', date: '2026-12-24T06:00:00Z' }, { sha: 'a2', date: '2026-12-24T08:30:00Z' }, { sha: 'a3', date: '2026-12-24T08:40:00Z' }] }],
    open: [4],
  })
})
