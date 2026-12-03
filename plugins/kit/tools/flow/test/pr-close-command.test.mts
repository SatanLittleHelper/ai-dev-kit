import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { doneStage } from '../src/done.mts'
import { startTask } from '../src/flow.mts'
import type { JiraTransition } from '../src/jira-transition.mts'
import { nextPackage } from '../src/next.mts'
import type { PrInfo, PrLookup } from '../src/pr.mts'
import { closeThrough, expectAgentPackage, expectBlocked, expectOk, initTestRepository, readStateFile, seed, stageOf, tempRoot } from './support.mts'

const STEP_DIR = 'docs/feat/steps/step-a'
const FOLDER = `${STEP_DIR}/`
const ROADMAP = 'docs/feat/roadmap-state.json'
const URL = 'https://forgejo.example/org/repo/pulls/7'
const NOW = new Date(2026, 11, 2)

const step = (id: string, over: object = {}) => ({ id, title: id, status: 'not-started', stepFolder: null, specPath: null, testPlanPath: null, planPath: null, ...over })

function writeRaw(root: string, text: string): void {
  mkdirSync(dirname(join(root, ROADMAP)), { recursive: true })
  writeFileSync(join(root, ROADMAP), text)
}

const writeRoadmap = (root: string, steps: object[]): void => writeRaw(root, `${JSON.stringify({ feature: 'feat', updatedAt: '2026-01-01T00:00:00.000Z', steps }, null, 2)}\n`)

// Задача у стадии pr. Роадмап пишется уже после закрытия стадий, чтобы синхронизация не меняла статусы шагов в фикстуре.
function atPr({ id = 'A0', stepDir = STEP_DIR, jira = false, steps }: { id?: string; stepDir?: string | null; jira?: boolean; steps?: object[] } = {}) {
  const root = gitRepo()
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/step-a\n')
  if (jira) {
    const state = seed(root, id)
    writeFileSync(join(root, 'tmp', 'flow', `${id}.json`), JSON.stringify({ ...state, tracker: 'jira', ...(stepDir ? { stepDir } : {}) }))
  } else {
    expectOk(startTask({ root, id, noTracker: true, ...(stepDir ? { stepDir } : {}) }))
  }
  closeThrough(root, id, 'review')
  if (steps) writeRoadmap(root, steps)

  return { root, id }
}

const open: PrInfo = { state: 'open', merged: false, headRef: 'step-a', fromFork: false, url: URL }

function stubs() {
  const calls = { pr: 0, jira: 0 }
  const prLookup: PrLookup = () => {
    calls.pr += 1
    return open
  }
  const jiraTransition: JiraTransition = (_root, key) => {
    calls.jira += 1
    return { code: 0, stdout: JSON.stringify({ key, url: 'https://jira.example.com/browse/ABC-1', status: 'transitioned', issueStatus: 'Ревью' }), stderr: '' }
  }

  return { calls, prLookup, jiraTransition }
}

const donePr = (root: string, id: string, s: ReturnType<typeof stubs>) => doneStage({ root, cwd: root, id, stage: 'pr', evidence: URL, prLookup: s.prLookup, jiraTransition: s.jiraTransition })

const prInstructions = (root: string, id: string): string[] => expectAgentPackage(nextPackage({ root, id, now: NOW })).agentPackage.instructions

function gitRepo(): string {
  const root = tempRoot()
  initTestRepository(root)

  return root
}

const COMMAND = /roadmap\/cli\/main\.mts' close B1 --roadmap feat/

test('U27: пакет pr со stepDir содержит точную команду, без stepDir и без состояния — нет', () => {
  const withState = atPr({ id: 'KEY-7', jira: true, steps: [step('B1', { stepFolder: FOLDER, status: 'implemented' })] })
  const lines = prInstructions(withState.root, 'KEY-7')

  const closing = lines.findIndex(line => COMMAND.test(line))
  const creating = lines.findIndex(line => line.startsWith('Создайте PR'))
  assert.ok(closing >= 0, JSON.stringify(lines))
  assert.ok(creating > closing, 'закрытие должно стоять раньше создания PR')
  assert.equal(lines.some(line => line.includes('KEY-7 --roadmap')), false)

  const plain = atPr({ id: 'PLAIN', stepDir: null })
  assert.equal(prInstructions(plain.root, 'PLAIN').some(line => /roadmap\/cli\/main\.mts/.test(line)), false)

  const withoutState = atPr({ id: 'NOSTATE' })
  const manual = prInstructions(withoutState.root, 'NOSTATE')
  assert.equal(manual.some(line => COMMAND.test(line)), false)
  assert.ok(manual.some(line => /закройте шаг роадмапа вручную/.test(line)))
})

test('U28: отказ flow done pr называет ту же команду; сценарии A0 сохранены', () => {
  const { root } = atPr({ id: 'KEY-7', jira: true, steps: [step('B1', { stepFolder: FOLDER, status: 'implemented' })] })

  const refused = expectBlocked(donePr(root, 'KEY-7', stubs()))

  assert.match(refused.reason, COMMAND)
  assert.equal(stageOf(readStateFile(root, 'KEY-7'), 'pr')?.status, 'pending')
})
