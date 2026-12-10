import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CliError, parseDraft } from '../cli/draft.mts'
import { digestOf, renderPreview } from '../cli/preview.mts'
import type { ReviewDraft } from '../src/types.mts'
import { API, REVIEWS_KEY, USER_KEY, list, ok, provider } from './helpers.mts'
import { harness } from './session-harness.mts'

const POST_REVIEW = `POST ${API}/pulls/42/reviews`
const draftJson = (comments: unknown[]): string => JSON.stringify({ verdict: 'comment', body: 'Итог', comments })
const rejects = (text: string): boolean => {
  try {
    parseDraft(text)
    return false
  } catch (error) {
    return error instanceof CliError && error.code === 2 && /comments\[0\]/.test(error.message)
  }
}
const published = async (draft: ReviewDraft) => {
  const { instance, calls } = provider({ [REVIEWS_KEY]: list('[]'), [USER_KEY]: ok('{"login":"me"}'), [POST_REVIEW]: ok('{"html_url":"https://x/review-1"}') })
  await instance.publishReview(42, draft)
  return (JSON.parse(calls.at(-1)?.init?.body ?? '{}') as { comments: Array<Record<string, unknown>> }).comments
}

test('U49: черновик принимает side и endLine', () => {
  const draft = parseDraft(draftJson([{ path: 'a.ts', line: 3, endLine: 5, side: 'old', body: 'x' }]))
  assert.deepEqual(draft.comments[0], { path: 'a.ts', line: 3, body: 'x', side: 'old', endLine: 5 })
})

test('U50: старый формат работает без изменений', async () => {
  const old = { path: 'a.ts', line: 3, body: 'x' }
  assert.deepEqual(parseDraft(draftJson([old])).comments[0], old)
  const h = harness({ files: { '.claude/dev-conventions.json': JSON.stringify({ features: { forgejoPrReview: false } }), 'd.json': JSON.stringify({ verdict: 'comment', body: 'Итог', comments: [old] }) } })
  assert.equal(await h.exec('pr', 'review', '42', '--file', 'd.json'), 0)
  const digest = digestOf(42, { action: 'review', draft: { verdict: 'comment', body: 'Итог', comments: [old] } })
  assert.equal(await h.exec('pr', 'review', '42', '--file', 'd.json', '--confirm', '--digest', digest), 0)
  assert.deepEqual(h.fake.published[0].draft.comments[0], old)
})

test('U51: недопустимые значения отклоняются кодом 2', () => {
  assert.ok(rejects(draftJson([{ path: 'a.ts', line: 3, side: 'left', body: 'x' }])))
  assert.ok(rejects(draftJson([{ path: 'a.ts', line: 5, endLine: 3, body: 'x' }])))
})

test('U52: сторона выбирает поле позиции в запросе Forgejo', async () => {
  const comments = await published({ verdict: 'comment', body: '', comments: [{ path: 'a.ts', line: 4, body: 'новая' }, { path: 'a.ts', line: 7, side: 'old', body: 'старая' }] })
  assert.deepEqual(comments, [{ path: 'a.ts', new_position: 4, body: 'новая' }, { path: 'a.ts', old_position: 7, body: 'старая' }])
})

test('U53: диапазон привязывается к последней строке, текст получает префикс', async () => {
  const draft: ReviewDraft = { verdict: 'comment', body: '', comments: [{ path: 'a.ts', line: 10, endLine: 12, body: 'Тут null' }] }
  const [comment] = await published(draft)
  assert.equal(comment.new_position, 12)
  assert.match(String(comment.body), /^строки 10–12/)
  assert.ok(String(comment.body).includes('Тут null'))
  const quotedBody = String(comment.body).split('\n').map(line => `> ${line}`).join('\n')
  assert.ok(renderPreview(42, { action: 'review', draft }).includes(quotedBody))
})
