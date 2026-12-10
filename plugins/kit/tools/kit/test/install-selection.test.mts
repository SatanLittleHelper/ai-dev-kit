import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { install, type InstallContext } from '../src/install/install.mts'
import { parseAgentList } from '../src/update-config.mts'
import { AGENTS, type Agent } from '../src/types.mts'
import { bareProject, fakeRunner, project, read, temp, treeSnapshot, write } from './doctor-support.mts'
import type { Call, Fake } from './doctor-support.mts'

const CONFIG = '.claude/dev-conventions.json'

const silent = (): InstallContext => ({
  tty: false,
  prompt: () => {
    throw new Error('без терминала вопрос задавать нельзя')
  },
})

const asking = (chosen: Agent[], calls: Agent[][] = []): InstallContext => ({
  tty: true,
  prompt: agents => {
    calls.push([...agents])
    return chosen
  },
})

function runInstall(root: string, agents: string | undefined, context: InstallContext, fake: Fake = {}) {
  const calls: Call[] = []
  const result = install({ cwd: root, text: false, agents }, fakeRunner(root, fake, calls), context)
  return { ...result, calls, report: () => JSON.parse(result.stdout) }
}

describe('install: выбор агентов и ранние коды выхода', () => {
  test('ошибка ручного ввода называет ввод, а не флаг --agents', () => {
    assert.deepEqual(parseAgentList(' codex, claude ', 'ответ'), ['claude', 'codex'])
    assert.throws(() => parseAgentList('cluade', 'ответ'), /^[^-]*ответ: неизвестный агент cluade/)
  })

  test('U12 --agents=opencode: применяются артефакты только opencode', () => {
    const root = project()
    const tree = treeSnapshot(root)
    const r = runInstall(root, 'opencode', silent())
    assert.equal(r.code, 0, r.stdout)
    assert.deepEqual(r.report().agents, ['opencode'])
    for (const part of ['install-mods', 'install-codex-plugins', 'dependencies/install.sh', 'remove-commit-rules.sh']) {
      assert.equal(r.calls.some(call => call.line.includes(part)), false, part)
    }
    assert.deepEqual(treeSnapshot(root), tree, 'codex/claude-секции не тронуты')
  })

  test('U13 без флага берётся kit.agents из dev-conventions, prompt не зовётся', () => {
    const root = project()
    write(root, CONFIG, JSON.stringify({ kit: { agents: ['codex'] } }))
    const promptCalls: Agent[][] = []
    const r = runInstall(root, undefined, asking(['claude'], promptCalls))
    assert.equal(r.code, 0, r.stdout)
    assert.deepEqual(r.report().agents, ['codex'])
    assert.deepEqual(promptCalls, [])
    assert.ok(r.calls.some(call => call.line.includes('install-codex-plugins.sh')))
    assert.equal(r.calls.some(call => call.line.includes('install-mods')), false)
    assert.equal(read(root, CONFIG), JSON.stringify({ kit: { agents: ['codex'] } }))
  })

  test('U14 при терминале без выбора задаётся вопрос, до ответа файлы не писались', () => {
    const root = bareProject()
    const treeBefore = treeSnapshot(root)
    const promptCalls: Agent[][] = []
    let treeAtPrompt = ''
    const context: InstallContext = {
      tty: true,
      prompt: agents => {
        promptCalls.push([...agents])
        treeAtPrompt = JSON.stringify(treeSnapshot(root))
        return ['claude']
      },
    }
    const r = runInstall(root, undefined, context)
    assert.equal(r.code, 0, r.stdout)
    assert.deepEqual(promptCalls, [[...AGENTS]])
    assert.equal(treeAtPrompt, JSON.stringify(treeBefore), 'вопрос задал после записи артефактов')
    assert.ok(existsSync(join(root, '.claude/settings.json')))
  })

  test('U15 без терминала и без выбора — needs-input, код 2, ни одного файла не создано', () => {
    const root = bareProject()
    const tree = treeSnapshot(root)
    const r = runInstall(root, undefined, silent())
    assert.equal(r.code, 2)
    assert.equal(r.report().result, 'needs-input')
    assert.ok(r.report().question)
    assert.deepEqual(r.calls.map(call => call.line), ['git rev-parse --show-toplevel'])
    assert.deepEqual(treeSnapshot(root), tree)
  })

  test('U16 install не пишет kit.agents; повтор без флага снова needs-input', () => {
    const root = project()
    assert.equal(existsSync(join(root, CONFIG)), false)
    assert.equal(runInstall(root, 'opencode', silent()).code, 0)
    assert.equal(existsSync(join(root, CONFIG)), false, 'install не персистит выбор')
    const again = runInstall(root, undefined, silent())
    assert.equal(again.code, 2)
    assert.equal(again.report().result, 'needs-input')
  })

  test('U28 вне git-репозитория — код 2, ничего не создано', () => {
    const root = temp()
    const r = runInstall(root, 'claude', silent(), { on: line => line.startsWith('git ') ? { code: 128 } : undefined })
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /git-репозиторий/)
    assert.deepEqual(readdirSync(root), [])
  })

  test('U29 git-репо без кита — код 2, файлов нет', () => {
    const root = temp()
    const r = runInstall(root, 'claude', silent())
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /ai-dev-kit/)
    assert.deepEqual(readdirSync(root), [])
  })

  test('U30 неверный kit.agents — код 2, файлов нет', () => {
    const root = project()
    const tree = treeSnapshot(root)
    write(root, CONFIG, JSON.stringify({ kit: { agents: ['bad'] } }))
    const r = runInstall(root, undefined, silent())
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /kit\.agents.*bad/)
    const after = treeSnapshot(root)
    for (const [path, content] of Object.entries(tree)) assert.equal(after[path], content, path)
  })
})
