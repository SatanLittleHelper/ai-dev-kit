import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { forgetTasks } from '../../flow/src/forget.mts'
import { closeStep } from '../src/close.mts'
import { finishRoadmap } from '../src/finish.mts'
import { processRunner } from '../src/git.mts'
import { initRoadmap } from '../src/init.mts'
import { markStep } from '../src/mark.mts'
import { pickStep } from '../src/pick.mts'
import { statusOf } from '../src/status.mts'
import type { Runner } from '../src/types.mts'
import { PLAN, TESTS, closeRepo, commitAll, finishRepo, flowStub, git, okTime, pushAll, repoWithOrigin, roadmapMd, stepIn, stepLine, taskWith, write } from './support.mts'

function finishedRepoWithOrigin() {
  return finishRepo({ tasks: [{ id: 'KEY-7', stepDir: 'docs/rm/steps/b1', finished: true }] })
}

function refsAndIndex(root: string): string {
  const refs = git(root, 'for-each-ref')
  if (git(root, 'rev-parse', '--is-bare-repository') === 'true') return refs

  return JSON.stringify([refs, git(root, 'rev-parse', 'HEAD'), git(root, 'ls-files', '-s')])
}

test('I23: старый роадмап без состояния доходит до pick', () => {
  const { work } = repoWithOrigin('trunk')
  write(work, 'docs/old/2026-12-01-old-roadmap.md', roadmapMd(stepLine('A1', { est: '1–2д / agent: 1–2д' }), stepLine('A2', { est: '1–2д / agent: 1–2д', depends: ['A1'] })))
  commitAll(work); pushAll(work)
  assert.equal((initRoadmap(work, 'old')).result, 'ok')
  commitAll(work, 'состояние'); git(work, 'push', '-q', 'origin', 'trunk')

  const run = processRunner(process.env)
  const status = statusOf(work, { run })
  assert.equal(status.result, 'ok')
  if (status.result !== 'ok') assert.fail(JSON.stringify(status))
  assert.equal(status.roadmaps.find(item => item.slug === 'old')?.steps.find(step => step.id === 'A1')?.status, 'ready')
  const picked = pickStep(work, 'A1', { run, stepSlug: 'a1', branch: 'br-old' })
  assert.equal(picked.result, 'ok')
  assert.equal(git(work, 'rev-parse', '--abbrev-ref', 'HEAD'), 'br-old')
})

test('I24: переход на совмещённый план и закрытие', () => {
  const { root, hashes } = closeRepo({ combinedPlan: true })
  const run = flowStub({ default: okTime(1, taskWith({ plan: hashes.plan })) }) // flow знает только совмещённый план; в состоянии остался testPlanPath
  const refused = closeStep(root, 'B1', { roadmap: 'rm', run })
  assert.equal(refused.result, 'blocked'); assert.match(refused.reason ?? '', /--clear test-plan/)

  assert.equal((markStep(root, 'B1', { roadmap: 'rm', clear: 'test-plan' })).result, 'ok')
  assert.equal((closeStep(root, 'B1', { roadmap: 'rm', run })).result, 'ok')
  assert.equal(existsSync(join(root, 'tmp/archive/rm/b1/2026-12-02-KEY-7-b1.md')), true)
  assert.equal(existsSync(join(root, PLAN)), false) // исходник совмещённого плана удалён
  assert.equal(stepIn(root, 'B1').testPlanPath, null)
  assert.equal(existsSync(join(root, TESTS)), true) // старый файл тест-плана остался на месте
})

test('I25: команды выполняются успешно и ничего не коммитят и не публикуют', () => {
  const forbidden = /(^| )(commit|push|pr create)( |$)|^gh /
  const watched = (inner: Runner, calls: string[]): Runner => (command, args, options) => { calls.push([command, ...args].join(' ')); return inner(command, args, options) }

  // close: подменяется только flow time
  const closing = closeRepo({ withOrigin: true })
  const closeCalls: string[] = []
  const beforeClose = refsAndIndex(closing.root)
  const closeResult = closeStep(closing.root, 'B1', { roadmap: 'rm', run: watched(flowStub({ default: okTime(1, taskWith(closing.hashes)) }), closeCalls) })
  assert.equal(closeResult.result, 'ok')
  assert.equal(stepIn(closing.root, 'B1').status, 'closed')
  assert.equal(refsAndIndex(closing.root), beforeClose)
  assert.deepEqual(closeCalls.filter(line => forbidden.test(line)), [])

  // mark: изменение целевого файла, без вызовов git на запись
  const marking = closeRepo({ withOrigin: true, status: 'spec-drafted' })
  const beforeMark = refsAndIndex(marking.root)
  assert.equal((markStep(marking.root, 'B1', { roadmap: 'rm', status: 'plan-drafted' })).result, 'ok')
  assert.equal(stepIn(marking.root, 'B1').status, 'plan-drafted')
  assert.equal(refsAndIndex(marking.root), beforeMark)

  // finish: настоящий flow forget через записывающий раннер; origin уже обновлён заранее, штатный fetch ссылок не меняет
  const finishing = finishedRepoWithOrigin()
  const finishCalls: string[] = []
  const beforeFinish = [refsAndIndex(finishing.work), refsAndIndex(finishing.origin)]
  const finishResult = finishRoadmap(finishing.work, 'rm', { run: watched(processRunner(process.env), finishCalls) })
  assert.equal(finishResult.result, 'ok')
  assert.equal(existsSync(join(finishing.work, 'docs/rm')), false)
  assert.equal(existsSync(join(finishing.work, 'tmp/flow/KEY-7.json')), false)
  assert.ok(finishCalls.some(line => /forget/.test(line) && !/--check/.test(line)))
  assert.deepEqual([refsAndIndex(finishing.work), refsAndIndex(finishing.origin)], beforeFinish)
  assert.deepEqual(finishCalls.filter(line => forbidden.test(line)), [])

  // forget напрямую
  const forgetting = finishedRepoWithOrigin()
  const beforeForget = refsAndIndex(forgetting.work)
  const forgot = forgetTasks({ root: forgetting.work, stepDir: 'docs/rm/steps/b1' })
  assert.equal(forgot.result, 'ok')
  assert.ok('forgotten' in forgot)
  assert.deepEqual([forgot.result, forgot.forgotten], ['ok', ['KEY-7']])
  assert.equal(existsSync(join(forgetting.work, 'tmp/flow/KEY-7.json')), false)
  assert.equal(refsAndIndex(forgetting.work), beforeForget)
})
