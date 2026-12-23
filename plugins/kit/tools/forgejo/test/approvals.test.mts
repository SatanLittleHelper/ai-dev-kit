import { test } from 'node:test'
import assert from 'node:assert/strict'
import { actionOf, scenarioOf, statusOf } from '../src/status.mts'
import { readRequiredApprovals } from '../src/devconv.mts'
import { renderDashboard } from '../src/dashboard.mts'
import { comment, data, pull, review, thread } from './helpers.mts'

const verdict = (over: Parameters<typeof data>[0]) => {
  const prData = data(over)
  const scenario = scenarioOf(prData)
  return [scenario, statusOf(prData, scenario)]
}
const conf = (json: string) => () => json

const own = pull({ author: 'me' })
const approveA = review({ id: 'a', author: 'alice' })
const approveC = review({ id: 'c', author: 'carol', submittedAt: '2026-10-01T13:00:00Z' })
const dropped = review({ id: 'a', author: 'alice', commitSha: 'h1', dismissed: true })
const changesC = review({ id: 'c0', author: 'carol', state: 'changes', commitSha: 'h1', dismissed: true, submittedAt: '2026-10-01T11:00:00Z' })
const threadBy = (author: string, resolved = true) => thread({ comments: [comment({ author })], resolved })

test('A1: порог по умолчанию — 1, из конфига берётся review.requiredApprovals', () => {
  assert.equal(readRequiredApprovals(conf('{}')), 1)
  assert.equal(readRequiredApprovals(conf('{"review":{"requiredApprovals":2}}')), 2)
})

test('A2: локальный файл перекрывает общий порог', () => {
  const read = (path: string) => path.endsWith('.local.json') ? '{"review":{"requiredApprovals":3}}' : '{"review":{"requiredApprovals":2}}'
  assert.equal(readRequiredApprovals(read), 3)
})

test('A3: не целое число от 1 — ошибка, а не молчаливая единица', () => {
  for (const value of ['0', '"2"', '1.5', '-1', 'null']) assert.throws(() => readRequiredApprovals(conf(`{"review":{"requiredApprovals":${value}}}`)), /requiredApprovals/, value)
})

test('A4: апрувов меньше порога — «ждём ревью», набралось — «готов к слиянию»', () => {
  assert.deepEqual(verdict({ pull: own, reviews: [approveA], requiredApprovals: 2 }), ['none-own', 'ждём ревью'])
  assert.deepEqual(verdict({ pull: own, reviews: [approveA, approveC], requiredApprovals: 2 }), ['none-own', 'готов к слиянию'])
  assert.equal(actionOf('none-own', 'ждём ревью', true, null), 'overview')
})

test('A5: апрувов меньше порога при открытом треде — не «закройте диалоги»', () => {
  assert.equal(verdict({ pull: own, reviews: [approveA], threads: [thread({ comments: [comment({ author: 'me' })] })], requiredApprovals: 2 })[1], 'ждём ревью')
})

test('A6: чужой PR, мой апрув есть, второго нет — «ждём ревью»; при запросе изменений — «ждём автора»', () => {
  assert.deepEqual(verdict({ reviews: [review()], requiredApprovals: 2 }), ['wait-author', 'ждём ревью'])
  assert.deepEqual(verdict({ reviews: [review(), review({ id: 'x', author: 'carol', state: 'changes' })], requiredApprovals: 2 }), ['wait-author', 'ждём автора'])
})

test('A7: сброшенный апрув засчитывается, если у апрувера нет открытых тредов, а замечания были у другого', () => {
  assert.equal(verdict({ pull: own, reviews: [dropped, changesC, approveC], requiredApprovals: 2 })[1], 'готов к слиянию')
  assert.equal(verdict({ pull: own, reviews: [dropped, approveC], threads: [threadBy('carol')], requiredApprovals: 2 })[1], 'готов к слиянию')
})

test('A8: сброшенный апрув без чужих замечаний не засчитывается', () => {
  assert.equal(verdict({ pull: own, reviews: [dropped] })[1], 'ждём ревью')
  assert.equal(verdict({ pull: own, reviews: [dropped], threads: [threadBy('alice')] })[1], 'ждём ревью')
  assert.equal(verdict({ pull: own, reviews: [dropped], threads: [threadBy('me')] })[1], 'ждём ревью')
})

test('A9: сброшенный апрув не засчитывается при своём открытом треде апрувера, на текущем head и после его запроса изменений', () => {
  const others = [changesC, approveC]
  const counted = (mine: ReturnType<typeof review>[], threads = [] as ReturnType<typeof thread>[]) =>
    verdict({ pull: own, reviews: [...mine, ...others], threads, requiredApprovals: 2 })[1]
  const open = thread({ comments: [comment({ author: 'alice' }), comment({ id: 'c2', author: 'me' })] })
  assert.equal(counted([dropped], [open]), 'ждём ревью')
  assert.equal(counted([{ ...dropped, commitSha: 'h2' }]), 'ждём ревью')
  assert.equal(counted([dropped, review({ id: 'a2', author: 'alice', state: 'changes', dismissed: true, submittedAt: '2026-10-01T12:00:00Z' })]), 'ждём ревью')
})

test('A10: комментарий после апрува его не отменяет', () => {
  const later = review({ id: 'a3', author: 'alice', state: 'comment', submittedAt: '2026-10-01T12:00:00Z' })
  assert.equal(verdict({ pull: own, reviews: [approveA, later] })[1], 'готов к слиянию')
})

test('A11: мой сброшенный, но засчитанный апрув не отправляет на «перепроверку»', () => {
  const myDropped = review({ commitSha: 'h1', dismissed: true })
  assert.deepEqual(verdict({ reviews: [myDropped, changesC] }), ['wait-author', 'готов к слиянию'])
  assert.deepEqual(verdict({ reviews: [myDropped] }), ['recheck', 'перепроверка'])
})

test('A12: колонка «Одобрения» показывает N/порог только при пороге больше 1', () => {
  const row = { number: 1, title: 't', author: 'bob', isOwn: false, headRef: 'f', scenario: 'review', status: 'на проверке', conflicted: false, ci: 'none', failedChecks: [], url: 'u', activity: '', baseRef: 'main', approvals: 1, stackParent: null } as const
  const result = { due: [{ ...row, failedChecks: [] }], waiting: [], truncated: false }
  assert.match(renderDashboard(result, 2), /\| 1\/2 ✅ \|/)
  assert.match(renderDashboard(result), /\| 1 ✅ \|/)
})
