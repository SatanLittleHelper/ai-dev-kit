import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { run } from '../cli/run.mts'
import { getStatus, startTask } from '../src/flow.mts'
import { mark } from '../src/history.mts'
import { nextPackage } from '../src/next.mts'
import { STAGE_NAMES, stageNamesFor } from '../src/stages.mts'
import { timeOf } from '../src/time.mts'
import type { TaskState } from '../src/types.mts'
import { PARALLEL_STAGE_NAMES } from '../src/parallel/route.mts'
import { upgradeTask } from '../src/upgrade.mts'
import { seedRules } from './rules-support.mts'
import { closeThrough, expectAgentPackage, expectBlocked, expectNeedsInput, expectOk, initTestRepository, readStateFile, seed, stageOf, tempRoot } from './support.mts'

const QUICK = ['ticket', 'in-progress', 'implement', 'simplify', 'check', 'local-test', 'review', 'pr'] as const

function seedQuick(root: string, id = 'Q-1'): TaskState {
  const state: TaskState = { id, type: 'quick', stages: QUICK.map(name => ({ name, status: 'pending' as const })) }
  mkdirSync(join(root, 'tmp', 'flow'), { recursive: true })
  writeFileSync(join(root, 'tmp', 'flow', `${id}.json`), JSON.stringify(state))
  return state
}

test('Q1: у quick нет документных стадий', () => {
  assert.deepEqual(stageNamesFor('quick'), QUICK)
})

test('Q2: состояние quick читается, status показывает тип', () => {
  const root = tempRoot()
  seedQuick(root)

  const response = expectOk(getStatus({ root, id: 'Q-1' }))

  assert.equal(response.type, 'quick')
  assert.equal(response.current, 'ticket')
})

test('Q3: запись истории хранит причину и событие upgrade', () => {
  const state: TaskState = { id: 'Q-1', type: 'quick', stages: [] }

  mark(state, 'start', undefined, new Date('2026-12-09T10:00:00Z'), 'простая правка, пользователь согласен')
  mark(state, 'upgrade', undefined, new Date('2026-12-09T11:00:00Z'), 'оказалась сложнее')

  assert.deepEqual(state.history, [
    { at: '2026-12-09T10:00:00.000Z', event: 'start', reason: 'простая правка, пользователь согласен' },
    { at: '2026-12-09T11:00:00.000Z', event: 'upgrade', reason: 'оказалась сложнее' },
  ])
})

test('Q4: quick без причины не стартует', () => {
  const root = tempRoot()

  const response = expectBlocked(startTask({ root, id: 'Q-1', noTracker: true, type: 'quick' }))

  assert.match(response.reason, /--reason/)
  assert.equal(existsSync(join(root, 'tmp')), false)
})

test('Q5: quick без трекера начинается с implement, причина в history', () => {
  const root = tempRoot()

  const response = expectOk(startTask({ root, id: 'Q-1', noTracker: true, type: 'quick', reason: 'правка в одну строку, пользователь согласен' }))

  const state = readStateFile(root, 'Q-1')
  assert.deepEqual(state.stages.map(stage => stage.name), [...QUICK])
  assert.equal(stageOf(state, 'in-progress')?.status, 'skipped')
  assert.equal(response.current, 'implement')
  assert.equal(response.type, 'quick')
  assert.equal(state.history?.[0]?.event, 'start')
  assert.equal(state.history?.[0]?.reason, 'правка в одну строку, пользователь согласен')
})

test('Q6: quick с трекером определяет тип по Jira', () => {
  const root = tempRoot()

  const response = expectOk(startTask({ root, id: 'ABC-42', type: 'quick', reason: 'мелкая правка' }))

  assert.equal(readStateFile(root, 'ABC-42').detectType, true)
  assert.equal(response.current, 'in-progress')
})

test('Q7: quick не принимает шаг роадмапа', () => {
  const root = tempRoot()

  const response = expectBlocked(startTask({ root, id: 'Q-1', noTracker: true, type: 'quick', reason: 'мелочь', stepDir: 'docs/feature/step-1' }))

  assert.match(response.reason, /--step-dir/)
  assert.equal(existsSync(join(root, 'tmp')), false)
})

test('Q8: неизвестный тип называет допустимые', () => {
  const root = tempRoot()

  assert.match(expectBlocked(startTask({ root, id: 'Q-1', noTracker: true, type: 'foo' })).reason, /bug, task, quick/)
})

test('Q9: Jira-баг уводит quick на маршрут bug и сообщает об этом', () => {
  const root = tempRoot()
  initTestRepository(root)
  seedRules(root)
  let output = ''
  const cli = (...args: string[]) => {
    run(args, {
      cwd: root,
      out: text => { output = text },
      jiraTransition: () => ({ code: 0, stdout: JSON.stringify({ key: 'ABC-42', url: 'https://jira.example.com/browse/ABC-42', status: 'transitioned', issueStatus: 'В работе', isBug: true }), stderr: '' }),
    })
    return JSON.parse(output)
  }
  cli('start', 'ABC-42', '--type', 'quick', '--reason', 'мелкая правка')

  const response = cli('next')

  assert.equal(response.type, 'bug')
  assert.equal(response.current, 'diagnosis')
  assert.match(response.instruction, /лёгкий маршрут потерян/)
  assert.equal(readStateFile(root, 'ABC-42').type, 'bug')
})

const NOW = new Date('2026-12-09T12:00:00Z')

function atImplement(root: string): void {
  seedQuick(root)
  const path = join(root, 'tmp', 'flow', 'Q-1.json')
  const state = JSON.parse(readFileSync(path, 'utf8')) as TaskState
  for (const name of ['ticket', 'in-progress'] as const) {
    const stage = state.stages.find(candidate => candidate.name === name)!
    stage.status = 'done'
    stage.evidence = 'Q-1'
  }
  writeFileSync(path, JSON.stringify(state))
}

test('Q10: implement у quick не задаёт вопрос и берёт метод inline', () => {
  const root = tempRoot()
  initTestRepository(root)
  seedRules(root)
  atImplement(root)

  const response = expectAgentPackage(nextPackage({ root, id: 'Q-1', now: NOW }))

  assert.equal(response.agentPackage.method, 'inline')
  assert.equal(readStateFile(root, 'Q-1').method, 'inline')
})

test('Q11: пакет implement у quick не ссылается на несуществующий план', () => {
  const root = tempRoot()
  initTestRepository(root)
  seedRules(root)
  atImplement(root)

  const text = expectAgentPackage(nextPackage({ root, id: 'Q-1', now: NOW })).agentPackage.instructions.join('\n')

  assert.doesNotMatch(text, /согласованный план/)
  assert.doesNotMatch(text, /уточните его у пользователя/)
  assert.match(text, /по описанию задачи от пользователя/)
  assert.match(text, /2–3 строки/)
})

test('quick: пакет implement содержит правило о совместимости и путь записи', () => {
  const root = tempRoot()
  initTestRepository(root)
  seedRules(root)
  atImplement(root)

  const text = expectAgentPackage(nextPackage({ root, id: 'Q-1', now: NOW })).agentPackage.instructions.join('\n')

  assert.match(text, /без решения пользователя/)
  assert.match(text, /не удаляйте и не сохраняйте молча/)
  assert.match(text, /tmp\/flow\/Q-1\/compat\.md/)
})

test('Q12: обычная задача без метода по-прежнему получает вопрос', () => {
  const root = tempRoot()
  initTestRepository(root)
  seedRules(root)
  seed(root, 'A1')
  closeThrough(root, 'A1', 'plan')

  const response = expectNeedsInput(nextPackage({ root, id: 'A1', now: NOW }))

  assert.match(response.question, /Начинаем реализацию/)
})

test('Q13: upgrade превращает quick в task и сохраняет закрытое', () => {
  const root = tempRoot()
  atImplement(root)
  const path = join(root, 'tmp', 'flow', 'Q-1.json')
  const before = JSON.parse(readFileSync(path, 'utf8')) as TaskState
  before.method = 'inline'
  writeFileSync(path, JSON.stringify(before))

  const response = expectOk(upgradeTask({ root, id: 'Q-1', reason: 'затрагивает публичный контракт' }))

  const state = readStateFile(root, 'Q-1')
  assert.equal(state.type, 'task')
  assert.deepEqual(state.stages.map(stage => stage.name), [...PARALLEL_STAGE_NAMES])
  assert.equal(state.route, 'parallel')
  assert.equal(stageOf(state, 'ticket')?.status, 'done')
  assert.equal(stageOf(state, 'spec')?.status, 'pending')
  assert.equal(state.method, undefined)
  assert.equal(response.current, 'spec')
  assert.equal(state.history?.at(-1)?.event, 'upgrade')
  assert.equal(state.history?.at(-1)?.reason, 'затрагивает публичный контракт')
})

test('Q14: upgrade отказывает после закрытого implement, у обычной задачи и без причины', () => {
  const root = tempRoot()
  atImplement(root)
  const path = join(root, 'tmp', 'flow', 'Q-1.json')
  const withoutReason = readFileSync(path, 'utf8')
  assert.match(expectBlocked(upgradeTask({ root, id: 'Q-1' })).reason, /--reason/)
  assert.equal(readFileSync(path, 'utf8'), withoutReason)

  const closed = JSON.parse(withoutReason) as TaskState
  const implement = closed.stages.find(stage => stage.name === 'implement')!
  implement.status = 'done'
  implement.evidence = 'tmp/flow/Q-1/implement.md'
  writeFileSync(path, JSON.stringify(closed))
  assert.match(expectBlocked(upgradeTask({ root, id: 'Q-1', reason: 'сложнее' })).reason, /implement уже закрыта/)

  seed(root, 'A1')
  assert.match(expectBlocked(upgradeTask({ root, id: 'A1', reason: 'сложнее' })).reason, /не на маршруте quick/)
})

test('Q15: CLI знает upgrade и требует причину для quick', () => {
  const root = tempRoot()
  initTestRepository(root)
  const codes: number[] = []
  let output = ''
  const cli = (...args: string[]) => {
    codes.push(run(args, { cwd: root, out: text => { output = text } }))
    return JSON.parse(output)
  }

  assert.equal(cli('start', 'Q-1', '--no-tracker', '--type', 'quick').result, 'blocked')
  assert.equal(cli('start', 'Q-1', '--no-tracker', '--type', 'quick', '--reason', 'мелочь').result, 'ok')
  assert.equal(cli('upgrade', '--task', 'Q-1', '--reason', 'сложнее').result, 'ok')
  assert.equal(cli('status', '--task', 'Q-1').current, 'spec')
  assert.deepEqual(codes.map(code => code !== 0), [true, false, false, false])
})

test('Q16: time не требует спеки у quick', () => {
  const root = tempRoot()
  seedQuick(root)
  const path = join(root, 'tmp', 'flow', 'Q-1.json')
  const state = JSON.parse(readFileSync(path, 'utf8')) as TaskState
  state.stages = state.stages.map(stage => ({ ...stage, status: 'done' as const, evidence: 'e' }))
  state.history = [
    { at: '2026-12-09T10:00:00.000Z', event: 'start' },
    { at: '2026-12-09T11:00:00.000Z', event: 'done', stage: 'implement' },
  ]
  writeFileSync(path, JSON.stringify(state))

  const response = timeOf({ root, id: 'Q-1' })

  assert.equal(response.result, 'ok')
  assert.equal((response as { task: { closeReady: boolean } }).task.closeReady, true)
})
