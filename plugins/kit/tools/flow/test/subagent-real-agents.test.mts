import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startTask } from '../src/flow.mts'
import { AGENT_CAPABILITIES } from '../src/agent-capabilities.mts'
import { seedRules } from './rules-support.mts'
import { expectOk, tempRoot } from './support.mts'
import { FIXTURE, asAgent, asWith, bodyOf, bugTask, freshTask, hasDelegation, mainText, normalTask, unavailableOf } from './subagent-support.mts'

const REAL = ['claude', 'codex', 'opencode']

test('E2 U1: Claude Code получает делегирование с инструментами E1', () => {
  const response = asAgent(normalTask('spec'), 'claude')

  assert.equal(hasDelegation(response), true)
  assert.ok(mainText(response).includes('инструмент Agent'))
  assert.ok(mainText(response).includes('SendMessage'))
})

test('E2 U2: OpenCode получает делегирование с инструментом subagent либо причину', () => {
  const response = asAgent(normalTask('spec'), 'opencode')

  if (hasDelegation(response)) {
    const text = mainText(response)
    assert.ok(text.includes('инструмент subagent'))
    assert.ok(text.includes('sessionID') || text.includes('продолжения диалога у этого агента нет'))
  } else {
    assert.ok(unavailableOf(response)?.trim())
  }
})

test('E2 U3: Codex получает делегирование с названием инструмента либо причину, не пустой ответ', () => {
  const response = asAgent(normalTask('spec'), 'codex')

  if (hasDelegation(response)) {
    const text = mainText(response)
    assert.match(text, /инструмент \S+/)
    assert.ok(/через \S+/.test(text) || text.includes('продолжения диалога у этого агента нет'))
  } else {
    assert.ok(unavailableOf(response)?.trim())
  }
})

test('E2 U5: причина отказа называет невыполненное условие поддержки', () => {
  const reasons = [unavailableOf(asWith(normalTask('spec'), 'refused', { capabilities: FIXTURE }))]
  for (const agent of REAL) reasons.push(unavailableOf(asAgent(normalTask('spec'), agent)))

  for (const reason of reasons.filter((value): value is string => value !== undefined)) assert.match(reason, /^условие [123]:/, reason)
  assert.ok(reasons[0])
})

test('E2 U6: причина отказа не оставляет промежуточного состояния', () => {
  const reasons = [unavailableOf(asWith(normalTask('spec'), 'refused', { capabilities: FIXTURE }))]
  for (const agent of REAL) reasons.push(unavailableOf(asAgent(normalTask('spec'), agent)))

  assert.ok(reasons[0], 'причина фикстурного агента')
  for (const reason of reasons.filter((value): value is string => value !== undefined)) assert.doesNotMatch(reason, /ожида|проверк[аи] не проведена|ещё не/i, reason)
})

test('E2 U21: каждый поддерживаемый агент получает subagentTask и инструкции на трёх стадиях', () => {
  const cells: [string, string | undefined][] = [['spec', undefined], ['test-plan', undefined], ['plan', 'inline']]

  for (const agent of REAL) {
    for (const [through, method] of cells) {
      const response = asAgent(normalTask(through as 'spec' | 'test-plan' | 'plan'), agent, method)
      if (unavailableOf(response)) continue
      const body = bodyOf(response)
      assert.equal(typeof body?.subagentTask, 'string', `${agent} ${through}`)
      assert.ok((body?.mainAgentInstructions as string[]).length > 0, `${agent} ${through}`)
    }
  }
  assert.equal(hasDelegation(asAgent(normalTask('spec'), 'claude')), true)
  for (const agent of ['resumable', 'oneshot', 'partial']) assert.equal(hasDelegation(asWith(normalTask('spec'), agent, { capabilities: FIXTURE })), true, agent)
})

// Форма ответа ячейки матрицы: есть ли задание и причина.
const shape = (response: ReturnType<typeof asAgent>) => ({ task: hasDelegation(response), unavailable: unavailableOf(response) !== undefined })

type Cell = { name: string; root: () => string; method?: string }

const quickRoot = (): string => {
  const root = tempRoot()
  seedRules(root)
  expectOk(startTask({ root, id: 'Q-1', noTracker: true, type: 'quick', reason: 'правка в одну строку, пользователь согласен' }))
  return root
}

const CELLS: Cell[] = [
  { name: 'spec', root: () => freshTask() },
  { name: 'test-plan', root: () => normalTask('spec') },
  { name: 'plan', root: () => normalTask('test-plan') },
  { name: 'implement inline', root: () => normalTask('plan'), method: 'inline' },
  { name: 'implement sidecar-implement', root: () => normalTask('plan'), method: 'sidecar-implement' },
  { name: 'implement subagent-driven-development', root: () => normalTask('plan'), method: 'subagent-driven-development' },
  { name: 'implement quick', root: quickRoot },
  { name: 'plan bug', root: () => bugTask('diagnosis') },
]

test('E2 U22: матрица агент × стадия × метод × маршрут для трёх агентов', () => {
  for (const cell of CELLS) {
    const claude = shape(asAgent(cell.root(), 'claude', cell.method))
    for (const agent of ['codex', 'opencode']) {
      const capability = AGENT_CAPABILITIES[agent]
      const response = asAgent(cell.root(), agent, cell.method)
      const sidecarRefused = capability.supported && cell.method === 'sidecar-implement' && !capability.sidecarImplement
      const expected = !capability.supported || sidecarRefused ? { task: false, unavailable: claude.task } : { task: claude.task, unavailable: false }

      assert.deepEqual(shape(response), expected, `${agent}: ${cell.name}`)
      if (sidecarRefused && claude.task) assert.match(unavailableOf(response) ?? '', /sidecar-implement не делегируется/, `${agent}: ${cell.name}`)
    }
  }
})
