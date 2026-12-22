import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { doneStage } from '../src/done.mts'
import { skipStage, startTask } from '../src/flow.mts'
import type { PrInfo, PrLookup } from '../src/pr.mts'
import { closeThrough, docPath, expectBlocked, expectOk, initTestRepository, readStateFile, stageOf, tempRoot } from './support.mts'

const URL = 'https://github.com/o/r/pull/42'
const REASON = `PR открыт: ${URL}; проверка только Forgejo`

function repository(origin = 'git@github.com:o/r.git'): string {
  const root = tempRoot()
  initTestRepository(root)
  writeFileSync(join(root, '.git', 'config'), `[remote "origin"]\n\turl = ${origin}\n`)
  return root
}

const merged = (over: Partial<PrInfo> = {}): PrInfo => ({ state: 'closed', merged: true, headRef: 'old-branch', fromFork: false, url: URL, ...over })

function skipped(reason = REASON, origin?: string, { id = 'A1', stepDir, jira = false }: { id?: string; stepDir?: string; jira?: boolean } = {}): string {
  const root = repository(origin)
  expectOk(startTask({ root, id, noTracker: true, ...(stepDir ? { stepDir } : {}) }))
  if (jira) {
    const state = readStateFile(root, id)
    writeFileSync(join(root, 'tmp', 'flow', `${id}.json`), JSON.stringify({ ...state, tracker: 'jira' }))
  }
  closeThrough(root, id, 'review')
  expectOk(skipStage({ root, id, stage: 'pr', reason }))
  return root
}

function writeStep(root: string, status: string): void {
  mkdirSync(join(root, 'docs', 'feat'), { recursive: true })
  writeFileSync(join(root, 'docs', 'feat', 'roadmap-state.json'), JSON.stringify({ feature: 'feat', steps: [{ id: 'A1', status, stepFolder: 'docs/feat/steps/s/' }] }))
}

function recover(root: string, found: PrInfo | { error: string } = merged(), evidence = URL, { id = 'A1', during }: { id?: string; during?: () => void } = {}) {
  const calls: number[] = []
  const jira: string[] = []
  const prLookup: PrLookup = (_root, number) => { calls.push(number); during?.(); return found }
  const response = doneStage({
    root, cwd: root, id, stage: 'pr', evidence, prLookup,
    jiraTransition: (_root, key) => { jira.push(key); return { code: 0, stdout: '', stderr: '' } },
  })
  return { response, calls, jira }
}

const stateText = (root: string): string => readFileSync(join(root, 'tmp', 'flow', 'A1.json'), 'utf8')

test('U5: слитый PR из причины пропуска закрывает стадию без метки времени и Jira', () => {
  const url = 'https://github.com/o/r/pull/43'
  const reason = `PR открыт: ${url}.`
  const root = skipped(reason, undefined, { id: 'ABC-1', jira: true })
  const before = readStateFile(root, 'ABC-1')

  const documents = before.stages.filter(stage => ['spec', 'test-plan', 'plan'].includes(stage.name)).map(stage => resolve(root, stage.evidence!))

  const { response, calls, jira } = recover(root, merged({ url }), url, { id: 'ABC-1' })

  expectOk(response)
  assert.equal(documents.length, 3)
  for (const path of documents) assert.equal(existsSync(path), false, path) // U8
  const after = readStateFile(root, 'ABC-1')
  assert.deepEqual(stageOf(after, 'pr'), { name: 'pr', status: 'done', reason, evidence: url })
  assert.deepEqual(after.history, before.history)
  assert.deepEqual([calls, jira], [[43], []])
})

test('U6: закрытый шаг с удалёнными планом и тест-планом восстанавливается', () => {
  const root = skipped(REASON, undefined, { stepDir: 'docs/feat/steps/s' })
  writeStep(root, 'closed')
  rmSync(docPath(root, 'plan'))
  rmSync(docPath(root, 'test-plan'))

  expectOk(recover(root).response)
  assert.deepEqual(stageOf(readStateFile(root, 'A1'), 'pr'), { name: 'pr', status: 'done', reason: REASON, evidence: URL })
})

test('U12: незакрытый шаг роадмапа не восстанавливается', () => {
  const root = skipped(REASON, undefined, { stepDir: 'docs/feat/steps/s' })
  writeStep(root, 'implemented')
  const before = stateText(root)

  const { response, calls } = recover(root)

  assert.match(expectBlocked(response).reason, /ещё не закрыт/)
  assert.deepEqual(calls, [])
  assert.equal(stateText(root), before)

  const during = skipped(REASON, undefined, { stepDir: 'docs/feat/steps/s' })
  writeStep(during, 'closed')
  expectBlocked(recover(during, merged(), URL, { during: () => writeStep(during, 'implemented') }).response)
  assert.equal(stageOf(readStateFile(during, 'A1'), 'pr')?.status, 'skipped')
})

test('U7: неподходящие причина, URL и PR отклоняются без записи', () => {
  const other = 'https://github.com/o/r/pull/7'
  const cases: { reason?: string; found?: PrInfo | { error: string }; evidence?: string; expected: RegExp }[] = [
    { reason: 'пропущено вручную', expected: /ровно один URL/ },
    { reason: `${URL}extra`, expected: /ровно один URL/ },
    { reason: `${URL}/files`, expected: /ровно один URL/ },
    { reason: `${URL};extra`, expected: /ровно один URL/ },
    { reason: `[A](${URL}),[B](${other}) ${URL}`, expected: /ровно один URL/ },
    { reason: `http://example.net/?ref=${URL}`, expected: /ровно один URL/ },
    { reason: `http://example.net/(${URL})`, expected: /ровно один URL/ },
    { reason: `${URL} и [${other}]`, expected: /ровно один URL/ },
    { reason: `${URL} и ${other}`, expected: /ровно один URL/ },
    { evidence: other, expected: /не совпадает с URL из причины/ },
    { found: merged({ state: 'open', merged: false }), expected: /не слит/ },
    { found: merged({ merged: false }), expected: /не слит/ },
    { found: merged({ fromFork: true }), expected: /форка/ },
    { found: merged({ url: other }), expected: /не совпадает/ },
    { found: merged({ url: 'https://github.com/pulls/project/pull/42' }), reason: 'PR: https://github.com/pull/project/pull/42', evidence: 'https://github.com/pull/project/pull/42', expected: /не совпадает/ },
    { found: { error: 'PR не найден' }, expected: /PR не найден/ },
  ]

  for (const { reason, found, evidence, expected } of cases) {
    const root = skipped(reason)
    const before = stateText(root)

    const { response, calls } = recover(root, found, evidence)

    assert.match(expectBlocked(response).reason, expected)
    if (found === undefined) assert.deepEqual(calls, [])
    assert.equal(stateText(root), before)
  }
})

test('U5: ссылка в Markdown и с финальной пунктуацией распознаётся', () => {
  for (const reason of [`см. [PR](${URL}).`, `PR открыт <${URL}>;`]) {
    expectOk(recover(skipped(reason)).response)
  }
})

test('U8: на другом хосте восстановление недоступно', () => {
  const root = skipped(REASON, 'git@forgejo.example:o/r.git')

  const { response, calls } = recover(root)

  assert.match(expectBlocked(response).reason, /github\.com/)
  assert.deepEqual(calls, [])
})

test('U9: отсутствующая спека сохраняет стадии, восстановление отклоняется', () => {
  const root = skipped()
  rmSync(docPath(root, 'spec'))

  const { response, calls } = recover(root)

  expectBlocked(response)
  assert.equal(stageOf(readStateFile(root, 'A1'), 'pr')?.status, 'skipped')
  assert.deepEqual(calls, [])

  const during = skipped()
  expectBlocked(recover(during, merged(), URL, { during: () => rmSync(docPath(during, 'spec')) }).response)
  assert.equal(stageOf(readStateFile(during, 'A1'), 'pr')?.status, 'skipped')
})
