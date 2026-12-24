import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { install } from '../src/install/install.mts'
import { fakeRunner, project as installProject } from './doctor-support.mts'
import { chosen, project, put, read, update } from './update-support.mts'

const CONFIG = '.claude/dev-conventions.json'
const LOCAL = '.claude/dev-conventions.local.json'
const config = (root: string) => JSON.parse(read(root, CONFIG))
const git = (root: string) => ({ has: () => true, run: () => ({ code: 0, stdout: `${root}\n`, stderr: '' }) })
const jira = (root: string, ...args: string[]) => dispatch(['jira', ...args], root, git(root))

describe('kit jira: ответ на вопрос о Jira', () => {
  test('no записывает отказ и сохраняет остальные настройки', () => {
    const root = project(chosen('claude'))
    assert.equal(jira(root, 'no').code, 0)
    assert.deepEqual(config(root), { kit: { agents: ['claude'] }, jira: { enabled: false } })
  })

  test('worklog и yes пишут адрес, префикс и флаг списания', () => {
    const root = project()
    assert.equal(jira(root, 'worklog', '--url', 'https://jira.example.com', '--prefix', 'ABC').code, 0)
    assert.deepEqual(config(root), { ticketPrefix: 'ABC', jira: { baseUrl: 'https://jira.example.com', worklog: { enabled: true } } })
    assert.equal(jira(root, 'yes').code, 0)
    assert.equal(config(root).jira.worklog.enabled, false)
    assert.equal(config(root).jira.baseUrl, 'https://jira.example.com')
  })

  test('без адреса, с кривым адресом или ответом ничего не пишется', () => {
    const root = project()
    for (const args of [['yes'], ['yes', '--url', 'jira', '--prefix', 'ABC'], ['yes', '--url', 'https://j.example.com'], ['maybe'], []]) {
      assert.equal(jira(root, ...args).code, 2, args.join(' '))
    }
    assert.equal(existsSync(join(root, CONFIG)), false)
  })
})

describe('update и install напоминают о Jira, пока нет решения', () => {
  const report = (files: Record<string, string> = {}) => update(project({ ...chosen('claude'), ...files })).report()
  const settings = (value: unknown) => ({ [CONFIG]: JSON.stringify({ kit: { agents: ['claude'] }, jira: value }) })

  test('нет решения — вопрос с тремя вариантами, обновление не блокируется', () => {
    const r = report()
    assert.equal(r.result, 'ok')
    assert.deepEqual(r.jira.answers.map((a: { id: string }) => a.id), ['no', 'worklog', 'yes'])
  })

  test('Jira настроена без решения о списании — два варианта', () => {
    assert.deepEqual(report(settings({ baseUrl: 'https://j.example.com' })).jira.answers.map((a: { id: string }) => a.id), ['worklog', 'yes'])
  })

  test('решение принято (в том числе в local) — вопроса нет', () => {
    assert.equal(report(settings({ enabled: false })).jira, undefined)
    assert.equal(report(settings({ baseUrl: 'https://j.example.com', worklog: { enabled: false } })).jira, undefined)
    assert.equal(report({ [LOCAL]: JSON.stringify({ jira: { enabled: false } }) }).jira, undefined)
  })

  test('install в терминале спрашивает и записывает, без терминала только напоминает', () => {
    const run = (tty: boolean) => {
      const root = installProject()
      put(root, CONFIG, JSON.stringify({ kit: { agents: ['opencode'] } }))
      const result = install({ cwd: root, text: false }, fakeRunner(root, {}, []), { tty, prompt: () => ['opencode'], promptJira: () => ({ answer: 'no' }) })
      return { root, report: JSON.parse(result.stdout) }
    }
    const asked = run(true)
    assert.equal(asked.report.jira, undefined)
    assert.deepEqual(config(asked.root).jira, { enabled: false })
    const silent = run(false)
    assert.ok(silent.report.jira.question)
    assert.equal(config(silent.root).jira, undefined)
  })
})
