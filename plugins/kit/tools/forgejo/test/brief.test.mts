import { test } from 'node:test'
import assert from 'node:assert/strict'
import { config, harness } from './session-harness.mts'

const REVIEW = 'tmp/drafts/pr-42-review.json'
const OUT = 'tmp/drafts/pr-42-brief.md'

function withReview(body: unknown) {
  return harness({ files: { ...config(), [REVIEW]: JSON.stringify(body) } })
}

test('U144: brief детерминированно кладёт markdown: вердикт, body, комментарии цитатами', async () => {
  const h = withReview({
    verdict: 'request-changes',
    body: 'Два замечания.',
    comments: [
      { path: 'src/a.ts', line: 5, endLine: 6, side: 'new', body: 'сделать так\nвторой абзац' },
      { path: 'src/b.ts', line: 1, body: 'короткое' },
    ],
  })
  assert.equal(await h.exec('pr', 'session', 'brief', '42', '--file', REVIEW, '--out', OUT), 0)
  assert.equal(h.calls.written[OUT], [
    '# PR #42 — замечания ревью',
    '',
    '**Вердикт:** request-changes',
    '',
    'Два замечания.',
    '',
    '## src/a.ts:5–6 (new)',
    '',
    '> сделать так',
    '> второй абзац',
    '',
    '## src/b.ts:1 (new)',
    '',
    '> короткое',
    '',
  ].join('\n'))
})

test('U145: brief: неверный черновик ревью — код 2 и русское сообщение, файл не пишется', async () => {
  for (const bad of [{ verdict: 'ok', body: '' }, { verdict: 'approve', body: 1 }, 'не объект']) {
    const h = withReview(bad)
    assert.equal(await h.exec('pr', 'session', 'brief', '42', '--file', REVIEW, '--out', OUT), 2)
    assert.match(h.err.join('\n'), /черновик ревью/)
    assert.equal(h.calls.written[OUT], undefined)
    h.err.length = 0
  }
})

test('U146: brief без комментариев — документ только с вердиктом и body', async () => {
  const h = withReview({ verdict: 'approve', body: 'чисто' })
  assert.equal(await h.exec('pr', 'session', 'brief', '42', '--file', REVIEW, '--out', OUT), 0)
  assert.ok(!h.calls.written[OUT].includes('##'))
  assert.match(h.calls.written[OUT], /\*\*Вердикт:\*\* approve/)
})
