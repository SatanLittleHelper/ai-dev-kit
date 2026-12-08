import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OutdatedBranchError, PublishUnknownError } from '../src/types.mts'
import { API, failure, ok, provider } from './helpers.mts'

const KEY = `POST ${API}/pulls/42/merge`

test('U71: mergePull шлёт POST /merge с Do и удалением ветки после слияния, как кнопка в UI', async () => {
  const { instance, calls } = provider({ [KEY]: ok('') })
  await instance.mergePull(42, 'squash', 'abc123')
  assert.equal(calls[0].init?.body, JSON.stringify({ Do: 'squash', head_commit_id: 'abc123', delete_branch_after_merge: true }))
})

test('U72: отказ сервера (4xx) пробрасывается, 5xx и сбой сети — статус слияния неизвестен', async () => {
  await assert.rejects(provider({ [KEY]: failure(405, 'not mergeable') }).instance.mergePull(42, 'merge', 'abc123'), error => !(error instanceof PublishUnknownError) && /HTTP 405/.test((error as Error).message))
  await assert.rejects(provider({ [KEY]: failure(500) }).instance.mergePull(42, 'merge', 'abc123'), PublishUnknownError)
  await assert.rejects(provider({ [KEY]: new Error('boom') }).instance.mergePull(42, 'merge', 'abc123'), PublishUnknownError)
})

test('U110: mergePull с force добавляет force_merge: true, как кнопка администратора в UI', async () => {
  const { instance, calls } = provider({ [KEY]: ok('') })
  await instance.mergePull(42, 'merge', 'abc123', true)
  assert.equal(calls[0].init?.body, JSON.stringify({ Do: 'merge', head_commit_id: 'abc123', delete_branch_after_merge: true, force_merge: true }))
})

const OUTDATED = '{"message":"not allowed to merge [reason: The head branch is behind the base branch]"}'

test('U120: отказ из-за отставшей ветки — OutdatedBranchError; с force и при других причинах — обычная ошибка', async () => {
  await assert.rejects(provider({ [KEY]: failure(405, OUTDATED) }).instance.mergePull(42, 'merge', 'abc123'), OutdatedBranchError)
  const plain = (error: unknown) => !(error instanceof OutdatedBranchError) && /HTTP 405/.test((error as Error).message)
  await assert.rejects(provider({ [KEY]: failure(405, OUTDATED) }).instance.mergePull(42, 'merge', 'abc123', true), plain)
  await assert.rejects(provider({ [KEY]: failure(405, 'Does not have enough approvals') }).instance.mergePull(42, 'merge', 'abc123'), plain)
})

test('U121: hasProtectedFiles — есть ли хоть одно правило защиты с шаблонами защищённых файлов', async () => {
  const rules = (body: string) => provider({ [`GET ${API}/branch_protections`]: ok(body) }).instance.hasProtectedFiles()
  assert.equal(await rules('[]'), false)
  assert.equal(await rules('[{"protected_file_patterns":""}]'), false)
  assert.equal(await rules('[{"protected_file_patterns":""},{"protected_file_patterns":".forgejo/**"}]'), true)
})
