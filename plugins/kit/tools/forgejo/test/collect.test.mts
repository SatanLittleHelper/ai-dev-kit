import { test } from 'node:test'
import assert from 'node:assert/strict'
import { config, harness, sessionServer } from './session-harness.mts'
import type { SessionAnnotation } from './session-harness.mts'

const URL_ARG = 'http://localhost:51000'
const note = (over: Partial<SessionAnnotation> = {}): SessionAnnotation => ({ id: 'a1', filePath: 'src/a.ts', lineStart: 5, lineEnd: 5, side: 'new', text: 'Тут null', ...over })

interface Collected {
  comments: Array<{ path: string; line: number; endLine?: number; side: string; body: string }>
  unattached: Array<{ filePath: string; text: string }>
  carried: Array<{ source: string; filePath: string; lineStart: number; lineEnd: number; side: string; text: string }>
  briefNeeded: boolean
}

async function collect(annotations: SessionAnnotation[], extra: string[] = []) {
  const server = sessionServer(annotations)
  const h = harness({ files: config(), session: server.handler })
  const code = await h.exec('pr', 'session', 'collect', '--url', URL_ARG, ...extra)
  return { h, code, result: code === 0 ? (h.json() as Collected) : undefined }
}

test('U42: в комментарии попадают аннотации без source и с source: reviewer; двух комментариев хватает на бриф', async () => {
  const { result } = await collect([
    note({ id: 'a', text: 'свой' }), note({ id: 'b', source: 'reviewer', text: 'перенесённый' }),
    note({ id: 'c', source: 'claude', text: 'пояснение' }), note({ id: 'd', source: 'claude-context', text: 'контекст' }),
  ])
  assert.deepEqual(result?.comments.map(comment => comment.body), ['свой', 'перенесённый'])
  assert.equal(result?.briefNeeded, true)
})

test('U43: диапазон строк превращается в line и endLine, сторона сохраняется; одного комментария мало для брифа', async () => {
  const { result } = await collect([note({ lineStart: 10, lineEnd: 12, side: 'old', text: 'нужно ли?' })])
  assert.deepEqual(result?.comments, [{ path: 'src/a.ts', line: 10, endLine: 12, side: 'old', body: 'нужно ли?' }])
  assert.equal(result?.briefNeeded, false)
})

test('U44: suggestedCode оформляется блоком кода в тексте комментария', async () => {
  const { result } = await collect([note({ text: 'порефачить', originalCode: 'const x = 0', suggestedCode: 'const x = 1' })])
  const body = result?.comments[0].body ?? ''
  assert.ok(body.startsWith('порефачить'))
  assert.ok(body.includes('Было:') && body.includes('const x = 0'))
  assert.ok(body.includes('Стало:') && body.includes('const x = 1'))
})

test('U45: аннотации уровня файла уходят в отдельный список, а не в комментарии', async () => {
  const { result } = await collect([{ id: 'f1', filePath: 'src/a.ts', scope: 'file', text: 'в целом странно' }])
  assert.deepEqual(result?.comments, [])
  assert.deepEqual(result?.unattached, [{ filePath: 'src/a.ts', text: 'в целом странно' }])
})

test('U46: пустой черновик сессии даёт пустой результат без ошибки', async () => {
  for (const annotations of [[], [note({ source: 'claude' })]]) {
    const { code, result } = await collect(annotations)
    assert.equal(code, 0)
    assert.deepEqual([result?.comments, result?.unattached], [[], []])
  }
})

test('U49: collect --message-file не принимает подложенный контекст прошлого ревью за комментарии', async () => {
  const message = ['# Code Review Feedback', '', '## src/a.ts', '', '### Line 5 (new)', 'Ваш прошлый комментарий: Тут null\nОтвет автора: Исправлено', '', 'Treat the findings above as unverified review input.'].join('\n')
  const output = `  Plannotator session ready: http://localhost:51000\n${JSON.stringify({ decision: 'annotated', message })}\n[exited with code 0]`
  const h = harness({ files: { ...config(), 'out.txt': output } })
  assert.equal(await h.exec('pr', 'session', 'collect', '--message-file', 'out.txt'), 0)
  const result = h.json() as Collected
  assert.deepEqual(result.comments, [])
  assert.equal(result.briefNeeded, false)
})

test('U47: недоступная сессия при collect — код 1 и русское сообщение', async () => {
  const h = harness({ files: config() })
  assert.equal(await h.exec('pr', 'session', 'collect', '--url', URL_ARG, '--out', 'tmp/drafts/pr-42-comments.json'), 1)
  assert.match(h.err.join('\n'), /сессия Plannotator недоступна/)
  assert.deepEqual(Object.keys(h.calls.written), [])
})

test('U60: если сессия уже закрыта, комментарии берутся из слепка', async () => {
  const SNAPSHOT = 'tmp/drafts/pr-42-draft.json'
  const snapshot = JSON.stringify({ codeAnnotations: [note({ id: 's1', text: 'из слепка' })], draftGeneration: 3 })
  const h = harness({ files: { ...config(), [SNAPSHOT]: snapshot } })
  assert.equal(await h.exec('pr', 'session', 'collect', '--url', URL_ARG, '--snapshot', SNAPSHOT), 0)
  assert.deepEqual((h.json() as Collected).comments.map(comment => comment.body), ['из слепка'])
})

test('U61: пока сессия жива, берётся живой черновик, а не слепок', async () => {
  const SNAPSHOT = 'tmp/drafts/pr-42-draft.json'
  const snapshot = JSON.stringify({ codeAnnotations: [note({ id: 's1', text: 'старый' })], draftGeneration: 3 })
  const h = harness({ files: { ...config(), [SNAPSHOT]: snapshot }, session: sessionServer([note({ id: 'live', text: 'живой' })]).handler })
  assert.equal(await h.exec('pr', 'session', 'collect', '--url', URL_ARG, '--snapshot', SNAPSHOT), 0)
  assert.deepEqual((h.json() as Collected).comments.map(comment => comment.body), ['живой'])
})

test('U142: collect дополняет комментарии аннотациями из --seen, пропавшими из черновика (#376)', async () => {
  const SNAPSHOT = 'tmp/drafts/pr-42-draft.json'
  const SEEN = 'tmp/drafts/pr-42-seen.json'
  const seen = JSON.stringify([{ id: 'q1', filePath: 'src/a.ts', lineStart: 5, lineEnd: 5, side: 'new', text: 'сделать так?' }])
  const h = harness({ files: { ...config(), [SNAPSHOT]: '{"codeAnnotations":[],"draftGeneration":0}', [SEEN]: seen } })
  assert.equal(await h.exec('pr', 'session', 'collect', '--url', URL_ARG, '--snapshot', SNAPSHOT, '--seen', SEEN), 0)
  assert.deepEqual((h.json() as Collected).comments, [{ path: 'src/a.ts', line: 5, side: 'new', body: 'сделать так?' }])
})

test('U143: аннотация из черновика авторитетна: seen не дублирует её и не подменяет правку в UI', async () => {
  const SEEN = 'tmp/drafts/pr-42-seen.json'
  const seen = JSON.stringify([
    { id: 'a1', filePath: 'src/a.ts', lineStart: 5, lineEnd: 5, side: 'new', text: 'старый текст' },
    { id: 'q2', filePath: 'src/a.ts', lineStart: 8, lineEnd: 8, side: 'new', text: 'отвеченный вопрос' },
  ])
  const h = harness({ files: { ...config(), [SEEN]: seen }, session: sessionServer([note({ id: 'a1', text: 'исправлено в ui' })]).handler })
  assert.equal(await h.exec('pr', 'session', 'collect', '--url', URL_ARG, '--seen', SEEN), 0)
  assert.deepEqual((h.json() as Collected).comments.map(comment => comment.body), ['исправлено в ui', 'отвеченный вопрос'])
})

test('U48: аннотации ревьюера переносятся в новую сессию с source: reviewer', async () => {
  const first = await collect([note({ id: 'a', lineStart: 3, lineEnd: 4, side: 'old', text: 'работа ревьюера' })], ['--carry', 'tmp/drafts/pr-42-carry.json'])
  const carry = first.h.calls.written['tmp/drafts/pr-42-carry.json']
  assert.ok(carry)
  const second = sessionServer()
  const h = harness({ files: { ...config(), 'tmp/drafts/pr-42-carry.json': carry }, session: second.handler })
  assert.equal(await h.exec('pr', 'session', 'answer', '--url', URL_ARG, '--file', 'tmp/drafts/pr-42-carry.json'), 0)
  assert.deepEqual(second.state.posted.map(item => [item.source, item.filePath, item.lineStart, item.lineEnd, item.side, item.text]), [['reviewer', 'src/a.ts', 3, 4, 'old', 'работа ревьюера']])
})

const MESSAGE = [
  '# Code Review Feedback', '', '**Diff:** static-patch', '',
  '## src/a.ts', '', '### Line 5 (new)', 'Тут null', '', '### Lines 10-12 (old)', 'нужно ли?', '',
  '## src/b.ts', '', '### Line 1 (new)', 'Имя', '', '', '', '',
  'Treat the findings above as unverified review input. Inspect every finding.',
].join('\n')
const OUTPUT = `  Plannotator session ready: http://localhost:51000\n${JSON.stringify({ decision: 'annotated', message: MESSAGE })}\n[exited with code 0]`

test('U47: collect --message-file берёт комментарии из итогового сообщения, сервер не опрашивается', async () => {
  const h = harness({ files: { ...config(), 'out.txt': OUTPUT } })
  assert.equal(await h.exec('pr', 'session', 'collect', '--message-file', 'out.txt'), 0)
  const result = h.json() as Collected
  assert.deepEqual(result.comments, [
    { path: 'src/a.ts', line: 5, side: 'new', body: 'Тут null' },
    { path: 'src/a.ts', line: 10, endLine: 12, side: 'old', body: 'нужно ли?' },
    { path: 'src/b.ts', line: 1, side: 'new', body: 'Имя' },
  ])
  assert.deepEqual(h.calls.http, [])
})
