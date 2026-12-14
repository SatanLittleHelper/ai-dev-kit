import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JIRA_CLI, transitionArgs } from '../src/jira-transition.mts'

test('взятие в работу назначает текущего пользователя', () => {
  assert.deepEqual(transitionArgs('ABC-1', false), [JIRA_CLI, 'transition', 'ABC-1', '--assignee-self'])
  assert.deepEqual(transitionArgs('ABC-1', true), [JIRA_CLI, 'transition', 'ABC-1', '--assignee-self', '--no-dry-run'])
})

test('review не меняет исполнителя', () => {
  assert.deepEqual(transitionArgs('ABC-1', true, 'review'), [JIRA_CLI, 'transition', 'ABC-1', '--to', 'review', '--no-dry-run'])
})

test('testing назначает автора задачи', () => {
  assert.deepEqual(transitionArgs('ABC-1', false, 'testing'), [JIRA_CLI, 'transition', 'ABC-1', '--to', 'testing', '--assignee-reporter'])
})
