import { test } from 'node:test'
import assert from 'node:assert/strict'
import { config, harness, sessionServer } from './session-harness.mts'

const URL_ARG = 'http://localhost:51000'

test('U62: чужой (не локальный) адрес сессии отклоняется кодом 2 до обращения к сети', async () => {
  const h = harness({ files: config(), session: sessionServer().handler })
  assert.equal(await h.exec('pr', 'session', 'collect', '--url', 'http://example.com:51000'), 2)
  assert.equal(h.calls.http.length, 0)
})

test('U57: 204 и пустое тело — это «аннотаций нет», а не ошибка', async () => {
  const server = sessionServer()
  server.state.draftReply = { status: 204, text: '' }
  const h = harness({ files: config(), session: server.handler })
  assert.equal(await h.exec('pr', 'session', 'collect', '--url', URL_ARG), 0)
  assert.deepEqual((h.json() as { comments: unknown[] }).comments, [])
})

test('U58: ответ неожиданной формы — код 1 и русское сообщение', async () => {
  for (const text of ['не json', '{"draftGeneration":1}']) {
    const server = sessionServer()
    server.state.draftReply = { status: 200, text }
    const h = harness({ files: config(), session: server.handler })
    assert.equal(await h.exec('pr', 'session', 'collect', '--url', URL_ARG), 1)
    assert.match(h.err.join('\n'), /формат ответа Plannotator изменился/)
  }
})

const ANSWER_FILE = 'tmp/drafts/answer.json'
const answer = (body: unknown) => ({ ...config(), [ANSWER_FILE]: JSON.stringify(body) })

test('U39: пояснение публикуется в сессию с теми же координатами и source: claude', async () => {
  const server = sessionServer()
  const h = harness({ files: answer([{ filePath: 'src/a.ts', lineStart: 2, lineEnd: 3, side: 'new', text: 'Пояснение' }]), session: server.handler })
  assert.equal(await h.exec('pr', 'session', 'answer', '--url', URL_ARG, '--file', ANSWER_FILE), 0)
  assert.deepEqual(server.state.posted, [{ source: 'claude', type: 'comment', scope: 'line', filePath: 'src/a.ts', lineStart: 2, lineEnd: 3, side: 'new', text: 'Пояснение' }])
})

test('прошлое замечание передаётся Plannotator как контекст', async () => {
  const server = sessionServer()
  const h = harness({ files: answer([{ filePath: 'src/a.ts', lineStart: 2, lineEnd: 2, side: 'new', source: 'claude-context', text: 'Прошлое замечание' }]), session: server.handler })
  assert.equal(await h.exec('pr', 'session', 'answer', '--url', URL_ARG, '--file', ANSWER_FILE), 0)
  assert.equal(server.state.posted[0].role, 'context')
})

test('U40: некорректный файл ответа отклоняется кодом 2', async () => {
  const server = sessionServer()
  for (const bad of [[{ filePath: 'src/a.ts', lineStart: 2, lineEnd: 2, side: 'new', text: '' }], [{ filePath: 'src/a.ts', lineStart: 'x', lineEnd: 2, side: 'new', text: 'ок' }]]) {
    const h = harness({ files: answer(bad), session: server.handler })
    assert.equal(await h.exec('pr', 'session', 'answer', '--url', URL_ARG, '--file', ANSWER_FILE), 2)
    assert.equal(h.calls.http.length, 0)
  }
})

test('U41: недоступная сессия при answer — код 1 и русское сообщение', async () => {
  const h = harness({ files: answer([{ filePath: 'src/a.ts', lineStart: 2, lineEnd: 2, side: 'new', text: 'ок' }]) })
  assert.equal(await h.exec('pr', 'session', 'answer', '--url', URL_ARG, '--file', ANSWER_FILE), 1)
  assert.match(h.err.join('\n'), /сессия Plannotator недоступна/)
})
