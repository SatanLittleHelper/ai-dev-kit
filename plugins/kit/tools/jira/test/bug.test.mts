import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { isBugType } from '../src/issue-details.mts'
import { sandbox, useFakeJira } from './support.mts'

const fake = useFakeJira()
const KEY = 'ABC-42'
const REPORTER = { login: 'ipetrov', name: 'Иван Петров', email: 'ipetrov@example.com' }
const NAMESAKE = { login: 'ipetrov2', name: 'Игорь Петров', email: 'ipetrov2@example.com' }
const CREATED = '2026-12-01T10:15:00+0300'
const TESTER = 'petrov@example.com'

function card(type = 'Баг', status = 'Ревью', destination = 'Тестирование'): void {
  fake.state.issues.push({ key: KEY, project: 'ABC', type, summary: 'Задача', description: '', status, reporter: REPORTER.login, created: CREATED })
  fake.state.users.unshift(NAMESAKE, REPORTER)
  fake.state.transitionOptions = [{ label: destination, destination }]
}

const afterMerge = (box: ReturnType<typeof sandbox>, ...flags: string[]) =>
  box.run(['after-merge', '--head-ref', `${KEY}-fix`, '--stack-open', '', '--no-dry-run', ...flags])

test('U1/U3: типы-баги по умолчанию и замена списка настройкой', () => {
  for (const type of ['Баг', 'Ошибка', 'Дефект', 'Bug', ' bug ']) assert.equal(isBugType(type), true, type)
  assert.equal(isBugType('Задача'), false)
  assert.equal(isBugType('Инцидент', ['Инцидент']), true)
  assert.equal(isBugType('Баг', ['Инцидент']), false)
})

const DETAILS = { issueType: 'Баг', isBug: true, reporter: { name: REPORTER.name, login: REPORTER.login }, createdAt: CREATED }

test('E1: get отдаёт тип, автора и дату создания', async () => {
  card()
  const response = await sandbox(fake).run(['get', KEY])
  assert.equal(response.code, 0, response.stderr)
  const { issueType, isBug, reporter, createdAt } = JSON.parse(response.stdout)
  assert.deepEqual({ issueType, isBug, reporter, createdAt }, DETAILS)
})

test('E2: transition возвращает те же сведения о задаче', async () => {
  card('Баг', 'Open', 'В работе')
  const response = await sandbox(fake).run(['transition', KEY, '--no-dry-run'])
  assert.equal(response.code, 0, response.stderr)
  const { issueType, isBug, reporter, createdAt } = JSON.parse(response.stdout)
  assert.deepEqual({ issueType, isBug, reporter, createdAt }, DETAILS)
})

test('E2/U3: jira.bugTypes действует на ответ перехода', async () => {
  card('Инцидент', 'Open', 'В работе')
  const response = await sandbox(fake, { jira: { bugTypes: ['Инцидент'] } }).run(['transition', KEY, '--no-dry-run'])
  assert.equal(JSON.parse(response.stdout).isBug, true)
})

test('E3: назначение автора выбирает точный логин, а не однофамильца', async () => {
  card()
  const response = await sandbox(fake).run(['transition', KEY, '--to', 'testing', '--assignee-reporter', '--no-dry-run'])
  assert.equal(response.code, 0, response.stderr)
  assert.equal(JSON.parse(response.stdout).assignee, REPORTER.login)
  assert.equal(fake.state.issues[0].assignee, REPORTER.login)
})

test('E4: неназначаемый автор не откатывает статус', async () => {
  card()
  fake.state.users = [NAMESAKE]
  const response = await sandbox(fake).run(['transition', KEY, '--to', 'testing', '--assignee-reporter', '--no-dry-run'])
  assert.notEqual(response.code, 0)
  assert.match(response.stderr, /Тестирование.*подтверждён/)
  assert.equal(fake.state.issues[0].status, 'Тестирование')
  assert.equal(fake.state.issues[0].assignee, undefined)
})

test('E5/U27/U28: after-merge отдаёт баг автору без вопроса про email', async () => {
  for (const jira of [{ testerEmail: TESTER }, {}]) {
    fake.reset()
    card()
    const box = sandbox(fake, { jira })
    const response = await afterMerge(box)
    assert.equal(response.code, 0, response.stderr)
    const result = JSON.parse(response.stdout)
    assert.equal(result.result, 'done')
    assert.equal(result.assignee, REPORTER.login)
    assert.equal(fake.state.issues[0].status, 'Тестирование')
    assert.equal(fake.state.issues[0].assignee, REPORTER.login)
  }
})

test('баг без читаемого автора всё равно уходит в тестирование', async () => {
  card()
  fake.state.issues[0].reporter = ''
  fake.state.issues[0].keepDetails = true
  const response = await afterMerge(sandbox(fake))
  assert.notEqual(response.code, 0)
  assert.match(response.stderr, /автор задачи на карточке не найден/)
  assert.equal(fake.state.issues[0].status, 'Тестирование')
})

test('comment отказывает при другом экземпляре Jira', async () => {
  card()
  process.env.JIRA_EXPECTED_INSTANCE = 'https://other.example.com'
  try {
    const response = await sandbox(fake).run(['comment', KEY, '--body-file', 'b.txt', '--no-dry-run'])
    assert.notEqual(response.code, 0)
    assert.equal(fake.state.commentSaves, 0)
  } finally {
    delete process.env.JIRA_EXPECTED_INSTANCE
  }
})

test('U29: обычная задача получает testerEmail', async () => {
  card('Задача')
  const response = await afterMerge(sandbox(fake, { jira: { testerEmail: TESTER } }))
  assert.equal(response.code, 0, response.stderr)
  assert.equal(fake.state.issues[0].assignee, 'petrov')
})

test('U30: --no-assignee оставляет исполнителя бага', async () => {
  card()
  const response = await afterMerge(sandbox(fake), '--no-assignee')
  assert.equal(response.code, 0, response.stderr)
  assert.equal(fake.state.assignments, 0)
})

test('U31: --tester-email у бага действует разово и не переписывает настройки', async () => {
  card()
  const box = sandbox(fake)
  const response = await afterMerge(box, '--tester-email', TESTER)
  assert.equal(response.code, 0, response.stderr)
  assert.equal(fake.state.issues[0].assignee, 'petrov')
  assert.equal(JSON.parse(readFileSync(join(box.cwd, '.claude', 'dev-conventions.json'), 'utf8')).jira.testerEmail, undefined)
})

test('U32: открытый стек не читает и не меняет карточку', async () => {
  card()
  const response = await sandbox(fake).run(['after-merge', '--head-ref', `${KEY}-fix`, '--stack-open', '44', '--no-dry-run'])
  assert.equal(JSON.parse(response.stdout).reason, 'stack-open')
  assert.equal(fake.state.issueReads, 0)
})
