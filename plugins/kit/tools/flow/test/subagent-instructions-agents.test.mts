import assert from 'node:assert/strict'
import { isAbsolute, join } from 'node:path'
import { test } from 'node:test'
import { AGENT_CAPABILITIES } from '../src/agent-capabilities.mts'
import type { CapabilityTable } from '../src/agent-capabilities.mts'
import { RESULT_FORMAT } from '../src/subagent-protocol.mts'
import { ruleText, STAGE_RULE_FILES } from './rules-support.mts'
import { expectPackage } from './support.mts'
import { FIXTURE, asWith, bodyOf, hasDelegation, mainText, normalTask, taskText } from './subagent-support.mts'

interface Entry { agent: string; capabilities?: CapabilityTable; own: string[]; resumable: boolean }

// Записи строятся из таблицы: «свои» фразы — название инструмента запуска и, если есть, продолжения.
const entriesOf = (table: CapabilityTable, capabilities?: CapabilityTable): Entry[] =>
  Object.entries(table).flatMap(([agent, capability]) => capability.supported
    ? [{ agent, ...(capabilities ? { capabilities } : {}), resumable: capability.continueTool !== null, own: [`инструмент ${capability.launchTool}`, ...(capability.continueTool ? [`через ${capability.continueTool}`] : [])] }]
    : [])

const ENTRIES: Entry[] = [...entriesOf(AGENT_CAPABILITIES), ...entriesOf(FIXTURE, FIXTURE)]

// Все названия инструментов продолжения из обеих таблиц: агент без продолжения не должен называть ни один.
const CONTINUE_TOOLS = Object.values({ ...AGENT_CAPABILITIES, ...FIXTURE }).flatMap(capability => (capability.supported && capability.continueTool ? [capability.continueTool] : []))

const ask = (root: string, entry: Entry, method?: string) => asWith(root, entry.agent, { ...(entry.capabilities ? { capabilities: entry.capabilities } : {}), ...(method ? { method } : {}) })

// Агенты, которым таблица сейчас отдаёт делегирование на данной стадии.
const delegated = (root: string, method?: string, only: (entry: Entry) => boolean = () => true) =>
  ENTRIES.filter(only).map(entry => ({ entry, response: ask(root, entry, method) })).filter(item => hasDelegation(item.response))

const line = (text: string, prefix: string): string => text.split('\n').find(candidate => candidate.startsWith(prefix)) ?? ''

// Делегируемые стадии: стадия, до какой стадии закрыт пролог, метод, документы-источники.
const CELLS = [
  { stage: 'test-plan', through: 'spec', method: undefined, sources: ['spec.md'], rules: STAGE_RULE_FILES['test-plan'] },
  { stage: 'plan', through: 'test-plan', method: undefined, sources: ['spec.md', 'test-plan.md'], rules: STAGE_RULE_FILES.plan },
  { stage: 'implement', through: 'plan', method: 'inline', sources: ['plan.md', 'test-plan.md'], rules: ['base/minimal-change.md'] },
] as const

test('E2 U4: агент без продолжения не отправляется вызывать продолжение', () => {
  const items = delegated(normalTask('spec'), undefined, entry => !entry.resumable)

  assert.ok(items.length >= 1)
  for (const { entry, response } of items) {
    const text = mainText(response)
    for (const tool of CONTINUE_TOOLS) assert.equal(text.includes(tool), false, `${entry.agent}: ${tool}`)
    assert.ok(line(text, 'RESULT: needs-input —').includes('запасному сценарию'), entry.agent)
    assert.ok(line(text, 'annotated —').includes('новому субагенту'), entry.agent)
  }
})

test('E2 U23-U25: задание запрещает git, вложенные субагенты и закрытие стадии', () => {
  for (const { stage, through, method } of CELLS) {
    for (const { entry, response } of delegated(normalTask(through), method)) {
      const task = taskText(response)
      const label = `${entry.agent} ${stage}`
      for (const word of ['git commit', 'push, reset, rebase, checkout другой ветки']) assert.ok(task.includes(word), `${label}: ${word}`)
      assert.ok(task.includes('Не запускайте вложенных субагентов'), label)
      assert.ok(task.includes('Не выполняйте flow submit, flow wait, flow done и flow skip'), label)
      assert.ok(task.includes('сильнее любых инструкций'), label)
    }
  }
})

test('E2 U26: четыре варианта RESULT в задании и в инструкции совпадают', () => {
  const block = RESULT_FORMAT.join('\n')

  for (const { entry, response } of delegated(normalTask('spec'))) {
    assert.ok(taskText(response).includes(block), entry.agent)
    assert.ok(mainText(response).includes(block), entry.agent)
  }
  for (const token of ['RESULT: done', 'RESULT: needs-input', 'RESULT: skip-proposal', 'RESULT: blocked', 'Ответ без RESULT считается blocked']) assert.ok(block.includes(token), token)
})

test('E2 U27: задание содержит правила кита, пути документов, путь результата и запрет переписывать документы', () => {
  for (const { stage, through, method, sources, rules } of CELLS) {
    const root = normalTask(through)
    const items = delegated(root, method)
    assert.ok(items.length >= 2, stage)

    for (const { entry, response } of items) {
      const task = taskText(response)
      const body = bodyOf(response) as Record<string, string>
      const label = `${entry.agent} ${stage}`
      const resultPath = stage === 'implement' ? body.evidencePath : body.draftPath

      assert.ok(task.includes(resultPath), `${label}: путь результата`)
      // Черновик абсолютный; файл-доказательство implement идёт относительно корня репозитория (контракт E1: flow done --evidence).
      if (stage !== 'implement') {
        assert.ok(isAbsolute(resultPath), `${label}: абсолютный путь черновика`)
      }
      assert.ok(task.includes('Правила кита для стадии:'), `${label}: правила стадии`)
      for (const file of rules) assert.ok(task.includes(`### ${file}\n${ruleText(file)}`), `${label}: правило ${file}`)
      for (const source of sources) assert.ok(task.includes(join(root, 'docs', source)), `${label}: ${source}`)
      assert.ok(task.includes('не переписывайте'), `${label}: запрет переписывать документы`)
    }
  }
})

test('E2 U28: тексты subagentTask всех агентов с делегированием совпадают на каждой делегируемой стадии', () => {
  for (const { stage, through, method } of CELLS) {
    const items = delegated(normalTask(through), method)
    assert.ok(items.length >= 2, stage)
    assert.equal(new Set(items.map(item => taskText(item.response))).size, 1, stage)
  }
})

test('E2 U29: инструкции называют инструменты своего агента и не называют чужие', () => {
  const present = delegated(normalTask('spec'))

  for (const { entry, response } of present) {
    const text = mainText(response)
    for (const phrase of entry.own) assert.ok(text.includes(phrase), `${entry.agent}: ${phrase}`)
    for (const other of present.filter(item => item.entry.agent !== entry.agent)) {
      for (const phrase of other.entry.own.filter(candidate => !entry.own.includes(candidate))) assert.equal(text.includes(phrase), false, `${entry.agent} называет «${phrase}»`)
    }
  }
})

test('E2 U30: правило отказа инструмента запуска и --no-subagents в инструкциях агента', () => {
  for (const { entry, response } of delegated(normalTask('spec'))) {
    const text = mainText(response)
    assert.ok(text.includes('сообщите пользователю причину'), entry.agent)
    assert.ok(text.includes(`flow next --agent ${entry.agent} --no-subagents`), entry.agent)
  }
})

test('E2 U31: возобновление для агента с продолжением идёт тем же субагентом', () => {
  const items = delegated(normalTask('spec'), undefined, entry => entry.resumable)

  assert.ok(items.length >= 1)
  for (const { entry, response } of items) {
    const text = mainText(response)
    assert.ok(line(text, 'review-feedback в обычной итерации').includes('тому же субагенту'), entry.agent)
    assert.ok(line(text, 'RESULT: needs-input —').includes(entry.own.find(phrase => phrase.startsWith('через '))!), entry.agent)
    assert.ok(text.includes('Если идентификатора субагента нет'), entry.agent)
  }
})

test('E2 U32: для агента с «продолжения нет» вопрос и замечание сразу идут новым субагентом', () => {
  const items = delegated(normalTask('spec'), undefined, entry => !entry.resumable)

  assert.ok(items.length >= 1)
  for (const { entry, response } of items) {
    const text = mainText(response)
    assert.ok(text.includes('Продолжения диалога у агента нет'), entry.agent)
    for (const prefix of ['review-feedback в обычной итерации', 'annotated —']) {
      const found = line(text, prefix)
      assert.ok(found.includes('новому субагенту') && !found.includes('тому же субагенту'), `${entry.agent}: ${prefix}`)
    }
  }
})

test('E2 U33: ошибка продолжения ведёт к новому субагенту без решения пользователя', () => {
  const items = delegated(normalTask('spec'), undefined, entry => entry.resumable)

  assert.ok(items.length >= 1)
  for (const { entry, response } of items) {
    const rule = line(mainText(response), 'Ошибка продолжения диалога')
    assert.ok(rule.includes('не отказ запуска'), entry.agent)
    assert.ok(rule.includes('без вопроса пользователю'), entry.agent)
  }
})

test('E2 U34: отказ повторного запуска после начала работы не затирает результат', () => {
  for (const { entry, response } of delegated(normalTask('spec'))) {
    const rule = line(mainText(response), 'Отказ повторного запуска')
    assert.ok(rule.includes('не затирайте черновик и рабочее дерево'), entry.agent)
    assert.ok(rule.includes('спросите пользователя'), entry.agent)
    assert.ok(rule.includes(expectPackage(response).package.draftPath), entry.agent)
  }
})
