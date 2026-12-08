import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { guard } from '../src/guard.mts'
import { closeStage, skipStage, startTask } from '../src/flow.mts'
import { setClock } from '../src/history.mts'
import { restartStage } from '../src/restart.mts'
import { submitDraft } from '../src/submit.mts'
import { waitForDecision } from '../src/wait.mts'
import { stubRunners } from './runners-support.mts'
import { seedRules } from './rules-support.mts'
import { begin, closeThrough, docPath, expectOk, readStateFile, seed, stageOf, tempRoot, writeDoc } from './support.mts'

const at = (hm: string): void => setClock(() => new Date(`2026-12-01T${hm}:00Z`))
const iso = (hm: string): string => `2026-12-01T${hm}:00.000Z`
function marks(root: string, id: string): string[] {
  const { history } = readStateFile(root, id)
  assert.ok(history, 'история переходов отсутствует')
  return history.map(entry => `${entry.event}:${entry.stage ?? ''}@${entry.at}`)
}

test('U1: start пишет первую метку', () => {
  const root = tempRoot()
  at('10:00')
  expectOk(startTask({ root, id: 'B1', noTracker: true }))

  assert.deepEqual(readStateFile(root, 'B1').history, [{ at: iso('10:00'), event: 'start' }])
})

test('U2: закрытие, пропуск и перезапуск пишут метки, в том числе для review и pr', () => {
  const root = tempRoot()
  at('10:00'); begin(root, 'T')
  at('10:20'); closeThrough(root, 'T', 'local-test')
  at('11:00'); expectOk(closeStage({ root, id: 'T', stage: 'review', evidence: 'ревью' }))
  at('11:40'); expectOk(closeStage({ root, id: 'T', stage: 'pr', evidence: 'https://example.com/o/r/pulls/1' }))
  const done = marks(root, 'T')
  assert.ok(done.includes(`done:review@${iso('11:00')}`))
  assert.ok(done.includes(`done:pr@${iso('11:40')}`))

  const skipRoot = tempRoot()
  at('10:00'); begin(skipRoot, 'S')
  at('10:10'); expectOk(skipStage({ root: skipRoot, id: 'S', stage: 'spec', reason: 'тест' }))
  assert.ok(marks(skipRoot, 'S').includes(`skip:spec@${iso('10:10')}`))

  const restartRoot = tempRoot()
  at('10:00'); begin(restartRoot, 'R')
  closeThrough(restartRoot, 'R', 'spec')
  expectOk(restartStage({ root: restartRoot, id: 'R', stage: 'spec', reason: 'другая задача', now: new Date('2026-12-01T12:00:00Z') }))
  assert.equal(marks(restartRoot, 'R').at(-1), `restart:spec@${iso('12:00')}`)
})

test('U3: метка закрытия документа ставится в момент решения, а не отправки и не входа в wait', () => {
  const root = tempRoot()
  at('10:00'); begin(root, 'A2')
  seedRules(root)
  const draft = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, '# Спека\n\nОписание поведения команды wait на русском языке.')
  const { runners, calls } = stubRunners({ review: [{ iter: 1, max: 3, verdict: 'NO_MAJOR_ISSUES', converged: true, blocking: 0, reportPath: 'review.md', atCap: false }] }) // решение ещё не записано
  const submitted = submitDraft({ root, cwd: root, id: 'A2', runners, now: new Date('2026-12-01T10:00:00Z') })
  assert.equal(submitted.result, 'pending', JSON.stringify(submitted))

  at('10:05') // вход в wait
  let waited = 0
  const response = waitForDecision({
    root, id: 'A2', timeoutMs: 60_000,
    sleep: () => { // решение приходит позже: часы переведены, файл результата записан
      waited += 1
      at('10:40')
      writeFileSync(calls.plannotator[0].resultFile, JSON.stringify({ decision: 'approved' }))
    },
  })

  assert.equal(response.result, 'approved')
  assert.equal(waited, 1)
  assert.ok(marks(root, 'A2').includes(`done:spec@${iso('10:40')}`))
  assert.equal(marks(root, 'A2').some(line => line.includes(iso('10:05'))), false)
})

test('U4: старый файл состояния без history читается без ошибок', () => {
  const root = tempRoot()
  seed(root, 'OLD')
  assert.equal(readStateFile(root, 'OLD').history, undefined)

  at('10:00')
  expectOk(skipStage({ root, id: 'OLD', stage: 'ticket', reason: 'тест' }))

  assert.deepEqual(readStateFile(root, 'OLD').history, [{ at: iso('10:00'), event: 'skip', stage: 'ticket' }])
})

test('U5: метки не сбрасывают согласованный документ и не создают дрейф', () => {
  const root = tempRoot()
  begin(root, 'B1')
  writeDoc(root, 'spec')
  expectOk(skipStage({ root, id: 'B1', stage: 'spec', reason: 'approved: docs/spec.md' }))
  const approved = stageOf(readStateFile(root, 'B1'), 'spec')

  assert.ok(approved)

  at('10:00')
  expectOk(closeStage({ root, id: 'B1', stage: 'test-plan', evidence: writeDoc(root, 'test-plan') }))

  const state = readStateFile(root, 'B1')
  const spec = stageOf(state, 'spec')
  assert.deepEqual([spec?.hash, spec?.evidence, spec?.status], [approved.hash, approved.evidence, 'skipped'])
  assert.equal(stageOf(state, 'test-plan')?.status, 'done')
  assert.equal(state.drift, undefined)
  assert.ok(marks(root, 'B1').length >= 3)
})

test('U6: защита завершённой задачи с изменённой спекой не меняется', () => {
  const root = tempRoot()
  begin(root, 'F1')
  closeThrough(root, 'F1', 'pr')
  assert.equal(guard({ root, event: 'push', branch: 'F1-fix' }).decision, 'allow')

  writeFileSync(docPath(root, 'spec'), 'правка после завершения')

  assert.equal(guard({ root, event: 'push', branch: 'F1-fix' }).decision, 'deny')
})
