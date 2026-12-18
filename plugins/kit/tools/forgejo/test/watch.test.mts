import { test } from 'node:test'
import assert from 'node:assert/strict'
import { config, harness, PATCH, sessionServer } from './session-harness.mts'
import type { SessionAnnotation } from './session-harness.mts'

const URL_ARG = 'http://localhost:51000'
const PATCH_PATH = 'tmp/drafts/pr-42.patch'
const SEEN = 'tmp/drafts/pr-42-seen.json'
const SNAPSHOT = 'tmp/drafts/pr-42-draft.json'
const question = (over: Partial<SessionAnnotation> = {}): SessionAnnotation => ({ id: 'a1', filePath: 'src/a.ts', lineStart: 2, lineEnd: 2, side: 'new', text: 'что это?', ...over })

function watching(annotations: SessionAnnotation[], sleeps?: number[]) {
  const server = sessionServer(annotations)
  const h = harness({ files: { ...config(), [PATCH_PATH]: PATCH }, session: server.handler, sleeps })
  return { server, h, watch: (wait = '0') => h.exec('pr', 'session', 'watch', '--url', URL_ARG, '--patch', PATCH_PATH, '--seen', SEEN, '--wait', wait) }
}

test('U32: watch возвращает новые аннотации ревьюера без source и без suggestedCode', async () => {
  const { h, watch } = watching([question()])
  assert.equal(await watch(), 0)
  const items = h.json() as Array<Record<string, unknown>>
  assert.deepEqual(items.map(item => [item.id, item.filePath, item.lineStart, item.lineEnd, item.side, item.text]), [['a1', 'src/a.ts', 2, 2, 'new', 'что это?']])
})

test('U33: аннотации с любым source пропускаются', async () => {
  const { h, watch } = watching(['claude', 'claude-context', 'reviewer'].map((source, index) => question({ id: `s${index}`, source })))
  assert.equal(await watch(), 0)
  assert.deepEqual(h.json(), [])
})

test('U34: аннотации с suggestedCode пропускаются', async () => {
  const { h, watch } = watching([question({ suggestedCode: 'const x = 1', originalCode: 'const x = 0' })])
  assert.equal(await watch(), 0)
  assert.deepEqual(h.json(), [])
})

test('U35: каждая аннотация возвращается один раз', async () => {
  const { h, watch } = watching([question()])
  assert.equal(await watch(), 0)
  assert.equal((h.json() as unknown[]).length, 1)
  h.out.length = 0
  assert.equal(await watch(), 0)
  assert.deepEqual(h.json(), [])
})

test('U36: к аннотации прикладывается код вокруг размеченных строк из патча', async () => {
  const { h, watch } = watching([question()])
  assert.equal(await watch(), 0)
  const [item] = h.json() as Array<{ code: string }>
  assert.ok(item.code.includes('2: TWO'))
  assert.ok(item.code.includes('1: one'))
})

test('U37: по истечении --wait без изменений возвращается пустой список', async () => {
  const sleeps: number[] = []
  const { h, watch } = watching([], sleeps)
  assert.equal(await watch('3'), 0)
  assert.deepEqual(h.json(), [])
  assert.equal(sleeps.length, 3)
})

test('U38: недоступная сессия при watch — код 1 и русское сообщение', async () => {
  const h = harness({ files: { ...config(), [PATCH_PATH]: PATCH } })
  assert.equal(await h.exec('pr', 'session', 'watch', '--url', URL_ARG, '--patch', PATCH_PATH, '--seen', SEEN), 1)
  assert.match(h.err.join('\n'), /сессия Plannotator недоступна/)
})

test('U62: чужой (не локальный) адрес сессии отклоняется кодом 2 до обращения к сети', async () => {
  const { h } = watching([question()])
  for (const cmd of [['watch', '--patch', PATCH_PATH, '--seen', SEEN], ['collect']]) {
    assert.equal(await h.exec('pr', 'session', ...cmd, '--url', 'http://example.com:51000'), 2)
  }
  assert.equal(h.calls.http.length, 0)
})

test('U57: 204 и пустое тело — это «аннотаций нет», а не ошибка', async () => {
  const { server, h, watch } = watching([question()])
  server.state.draftReply = { status: 204, text: '' }
  assert.equal(await watch(), 0)
  assert.deepEqual(h.json(), [])
})

test('U58: ответ неожиданной формы — код 1 и русское сообщение', async () => {
  for (const text of ['не json', '{"draftGeneration":1}']) {
    const { server, h, watch } = watching([question()])
    server.state.draftReply = { status: 200, text }
    assert.equal(await watch(), 1)
    assert.match(h.err.join('\n'), /формат ответа Plannotator изменился/)
  }
})

test('U59: watch записывает полный слепок черновика в --snapshot', async () => {
  const { h } = watching([question()])
  const code = await h.exec('pr', 'session', 'watch', '--url', URL_ARG, '--patch', PATCH_PATH, '--seen', SEEN, '--snapshot', SNAPSHOT, '--wait', '0')
  assert.equal(code, 0)
  assert.deepEqual(JSON.parse(h.calls.written[SNAPSHOT]), { codeAnnotations: [question()], draftGeneration: 1 })
})

test('watch сохраняет последнюю прочитанную правку, даже если следующий опрос застаёт закрытую сессию', async () => {
  const updated = question({ suggestedCode: 'const x = 1' })
  const server = sessionServer([updated])
  let open = true
  const h = harness({
    files: { ...config(), [PATCH_PATH]: PATCH },
    session: (...args) => {
      if (!open) throw new Error('connect ECONNREFUSED')
      open = false
      return server.handler(...args)
    },
  })

  assert.equal(await h.exec('pr', 'session', 'watch', '--url', URL_ARG, '--patch', PATCH_PATH, '--seen', SEEN, '--snapshot', SNAPSHOT, '--wait', '1'), 1)
  assert.deepEqual(JSON.parse(h.calls.written[SNAPSHOT] ?? 'null'), { codeAnnotations: [updated], draftGeneration: 1 })
})

test('U139: watch пишет в seen-файл полные аннотации ревьюера, а не только id', async () => {
  const { h, watch } = watching([question()])
  assert.equal(await watch(), 0)
  assert.deepEqual(JSON.parse(h.calls.written[SEEN]), [{ id: 'a1', filePath: 'src/a.ts', lineStart: 2, lineEnd: 2, side: 'new', text: 'что это?' }])
})

test('U140: watch дополняет seen новыми аннотациями, не теряя прежние', async () => {
  const { server, h, watch } = watching([question()])
  assert.equal(await watch(), 0)
  server.state.annotations = [question({ id: 'a2', text: 'а тут?' })]
  server.state.generation = 2
  h.out.length = 0
  assert.equal(await watch(), 0)
  assert.deepEqual((JSON.parse(h.calls.written[SEEN]) as Array<{ id: string }>).map(item => item.id), ['a1', 'a2'])
})

test('U141: мусор (старый формат) вместо массива items в seen — пустой seen, watch не ломается', async () => {
  const server = sessionServer([question()])
  const h = harness({ files: { ...config(), [PATCH_PATH]: PATCH, [SEEN]: '["a1"]' }, session: server.handler })
  assert.equal(await h.exec('pr', 'session', 'watch', '--url', URL_ARG, '--patch', PATCH_PATH, '--seen', SEEN, '--wait', '0'), 0)
  assert.equal((h.json() as unknown[]).length, 1)
  assert.deepEqual(JSON.parse(h.calls.written[SEEN]), [{ id: 'a1', filePath: 'src/a.ts', lineStart: 2, lineEnd: 2, side: 'new', text: 'что это?' }])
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
