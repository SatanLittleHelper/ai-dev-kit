import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { run } from '../cli/run.mts'
import { doneStage } from '../src/done.mts'
import { startTask } from '../src/flow.mts'
import type { JiraTransition } from '../src/jira-transition.mts'
import { nextPackage } from '../src/next.mts'
import type { PrInfo, PrLookup } from '../src/pr.mts'
import { closeThrough, expectAgentPackage, expectBlocked, expectOk, initTestRepository, reach, readStateFile, seed, stageOf, tempRoot, toLegacy } from './support.mts'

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
  toLegacy(root, id)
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

// Вызов CLI в этом же процессе: тот же путь, что у реальной команды, без ручной очистки очередей между вызовами.
function flow(root: string, ...argv: string[]): { code: number; text: string; json: { result?: string; warnings?: string[]; agentPackage?: unknown } } {
  let text = ''
  const code = run(argv, { cwd: root, now: () => NOW, prLookup: () => open, out: chunk => { text += chunk } })

  return { code, text, json: argv.includes('--text') ? {} : JSON.parse(text) }
}

test('A0 U1: пакет pr задачи со stepDir напоминает закрыть шаг до создания PR', () => {
  const { root, id } = atPr()

  const lines = prInstructions(root, id)

  const closing = lines.findIndex(line => line.includes('закройте шаг роадмапа вручную') && line.includes(STEP_DIR))
  const creating = lines.findIndex(line => line.startsWith('Создайте PR'))
  assert.ok(closing >= 0, `нет инструкции закрытия: ${JSON.stringify(lines)}`)
  assert.ok(creating > closing, 'инструкция закрытия должна стоять раньше создания PR')
  assert.ok(lines.some(line => line.includes('flow done pr --evidence <URL PR>')))
})

test('A0 U2: пакет pr обычной задачи объясняет разрешение после review', () => {
  const { root, id } = atPr({ stepDir: null })

  const lines = prInstructions(root, id)

  assert.match(lines[0], /review получила approved.*без отдельной просьбы.*коммит и push/)
  assert.match(lines[0], /review пропущена или не согласована.*явная просьба/)
  assert.ok(lines[1].startsWith('Создайте PR'))
  assert.ok(lines[2].includes('flow done pr --evidence <URL PR>'))
  assert.equal(lines.some(line => /роадмап/i.test(line)), false)
})

test('A0 U3: незакрытый шаг блокирует pr до обращения к PR и Jira', () => {
  const { root, id } = atPr({ id: 'ABC-1', jira: true, steps: [step('A0', { stepFolder: FOLDER, status: 'implemented' })] })
  const s = stubs()

  const response = expectBlocked(donePr(root, id, s))

  assert.match(response.reason, /A0/)
  assert.match(response.reason, /roadmap\/cli\/main\.mts' close A0 --roadmap feat/)
  assert.ok(response.reason.includes(STEP_DIR))
  assert.ok(response.reason.includes('flow done pr --evidence <URL PR>'))
  assert.equal(stageOf(readStateFile(root, id), 'pr')?.status, 'pending')
  assert.deepEqual([s.calls.pr, s.calls.jira], [0, 0])
})

test('A0 U4: шаг без поля status тоже блокирует', () => {
  const { root, id } = atPr({ id: 'ABC-1', jira: true, steps: [{ ...step('A0', { stepFolder: FOLDER }), status: undefined }] })

  const response = expectBlocked(donePr(root, id, stubs()))

  assert.match(response.reason, /статус «не задан»/)
  assert.equal(stageOf(readStateFile(root, id), 'pr')?.status, 'pending')
})

test('A0 U5: закрытый шаг пропускает', () => {
  const { root, id } = atPr({ id: 'ABC-1', jira: true, steps: [step('A0', { stepFolder: FOLDER, status: 'closed' })] })
  const s = stubs()

  expectOk(donePr(root, id, s))

  assert.equal(stageOf(readStateFile(root, id), 'pr')?.status, 'done')
  assert.deepEqual([s.calls.pr, s.calls.jira], [1, 1])
})

test('A0 U6: без файла состояния роадмапа проверки нет', () => {
  const { root, id } = atPr()

  expectOk(donePr(root, id, stubs()))

  assert.equal(stageOf(readStateFile(root, id), 'pr')?.status, 'done')
})

test('A0 U7: если шаг не найден, проверки нет', () => {
  const { root, id } = atPr({ steps: [step('Z1')] })

  expectOk(donePr(root, id, stubs()))

  assert.equal(stageOf(readStateFile(root, id), 'pr')?.status, 'done')
})

test('A0 U8: нечитаемое состояние не блокирует pr и даёт одно предупреждение', () => {
  const { root, id } = atPr()
  writeRaw(root, '{ broken')

  const response = flow(root, 'done', 'pr', '--task', id, '--evidence', URL)

  assert.equal(response.json.result, 'ok')
  assert.equal(stageOf(readStateFile(root, id), 'pr')?.status, 'done')
  assert.equal(response.json.warnings?.length, 1)
})

test('A0 U10: сбой при start даёт предупреждение, работа продолжается', () => {
  const root = gitRepo()
  writeRaw(root, '{ broken')

  const started = flow(root, 'start', 'A0', '--no-tracker', '--step-dir', STEP_DIR)

  assert.equal(started.json.result, 'ok')
  assert.equal(started.code, 0)
  assert.equal(started.json.warnings?.length, 1)
  assert.match(started.json.warnings?.[0] ?? '', /JSON/)
  assert.equal(readStateFile(root, 'A0').stepDir, STEP_DIR)
})

test('A0 U11: предупреждение доходит и в ответах, обходящих ok()', () => {
  const root = gitRepo()
  flow(root, 'start', 'A0', '--no-tracker', '--step-dir', STEP_DIR)
  toLegacy(root, 'A0')
  reach(root, 'A0', 'implement')
  writeRaw(root, '{ broken')

  const response = flow(root, 'next', '--method', 'inline', '--task', 'A0')

  assert.equal(response.json.result, 'ok')
  assert.ok(response.json.agentPackage)
  assert.equal(response.json.warnings?.length, 1)
})

test('A0 U12: предупреждения не переходят между вызовами', () => {
  const broken = gitRepo()
  writeRaw(broken, '{ broken')
  const first = flow(broken, 'start', 'A0', '--no-tracker', '--step-dir', STEP_DIR)
  assert.equal(first.json.warnings?.length, 1)

  const healthy = gitRepo()
  writeRoadmap(healthy, [step('A0')])
  const second = flow(healthy, 'start', 'A0', '--no-tracker', '--step-dir', STEP_DIR)
  const third = flow(healthy, 'status', '--task', 'A0')

  assert.equal(second.json.warnings, undefined)
  assert.equal(third.json.warnings, undefined)
})

test('A0 U13: в текстовом режиме предупреждение выводится', () => {
  const root = gitRepo()
  writeRaw(root, '{ broken')

  const started = flow(root, 'start', 'A0', '--no-tracker', '--step-dir', STEP_DIR, '--text')

  assert.match(started.text, /^Предупреждение: /m)
})
