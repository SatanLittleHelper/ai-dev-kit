import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseTransitionArgs } from '../cli/args.mts'
import { CliError } from '../src/errors.mts'
import { sandbox, useFakeJira } from './support.mts'

const fake = useFakeJira()
const KEY = 'ABC-43'

function issue(status = 'Open'): void {
  fake.state.issues.push({ key: KEY, project: 'ABC', type: 'Task', summary: 'Задача', description: '', status })
  fake.state.transitionLayout = 'menu'
  fake.state.transitionOptions = [{ label: 'In Progress', destination: 'In Progress' }]
}

const transition = (...flags: string[]) => sandbox(fake).run(['transition', KEY, ...flags])

test('S1: --assignee-self разбирается', () => {
  assert.deepEqual(parseTransitionArgs(['ABC-1', '--assignee-self']), { key: 'ABC-1', dryRun: undefined, target: 'in-progress', assignSelf: true })
})

test('S2: --assignee-self несовместим с --assignee и --assignee-reporter', () => {
  for (const other of [['--assignee', 'petrov@example.com'], ['--assignee-reporter']]) {
    assert.throws(() => parseTransitionArgs(['ABC-1', '--assignee-self', ...other]), (error: unknown) => error instanceof CliError && /взаимоисключающие/.test(error.message))
  }
})

test('S3: переход в «В работе» и назначение текущего пользователя', async () => {
  issue()
  const response = await transition('--assignee-self', '--no-dry-run')

  assert.equal(response.code, 0, response.stderr)
  assert.deepEqual(JSON.parse(response.stdout), {
    key: KEY, url: `${fake.url}/browse/${KEY}`, status: 'transitioned', issueStatus: 'In Progress', assignee: 'ivanov',
  })
  assert.equal(fake.state.transitions, 1)
  assert.equal(fake.state.issues[0].assignee, 'ivanov')
})

test('S4: задача уже в работе — только назначение', async () => {
  issue('In Progress')
  const response = await transition('--assignee-self', '--no-dry-run')

  assert.equal(response.code, 0, response.stderr)
  assert.equal(JSON.parse(response.stdout).status, 'already-in-progress')
  assert.equal(fake.state.transitions, 0)
  assert.equal(fake.state.issues[0].assignee, 'ivanov')
})

test('S5: пробный запуск показывает исполнителя и ничего не меняет', async () => {
  issue()
  const response = await transition('--assignee-self', '--dry-run')

  assert.equal(response.code, 0, response.stderr)
  const result = JSON.parse(response.stdout)
  assert.equal(result.status, 'dry-run')
  assert.equal(result.assignee, 'ivanov')
  assert.equal(fake.state.transitions, 0)
  assert.equal(fake.state.assignments, 0)
  assert.equal(fake.state.issues[0].assignee, undefined)
})

test('S6: нет AJS — ненулевой код, статус не изменён', async () => {
  issue()
  fake.state.hideAjs = true
  const response = await transition('--assignee-self', '--no-dry-run')

  assert.notEqual(response.code, 0)
  assert.match(response.stderr, /AJS\.params\.loggedInUser/)
  assert.equal(fake.state.transitions, 0)
  assert.equal(fake.state.assignments, 0)
})

test('S7: нет AJS при уже «В работе» — тоже отказ, исполнитель не назначен', async () => {
  issue('In Progress')
  fake.state.hideAjs = true
  const response = await transition('--assignee-self', '--no-dry-run')

  assert.notEqual(response.code, 0)
  assert.equal(fake.state.assignments, 0)
  assert.equal(fake.state.issues[0].assignee, undefined)
})
