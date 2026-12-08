import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { doctorRun, editJson, fakeRunner, KIT, project, temp, treeSnapshot, write } from './doctor-support.mts'
import type { Call, Fake } from './doctor-support.mts'

const SETTINGS = '.claude/settings.json'
const CONFIG = '.claude/dev-conventions.json'

function statusRun(root: string, fake: Fake = {}, args: string[] = []) {
  const calls: Call[] = []
  const result = dispatch(['status', ...args], root, fakeRunner(root, fake, calls))
  return { ...result, calls, report: () => JSON.parse(result.stdout) }
}

const component = (report: any, id: string) => report.components.find((c: { id: string }) => c.id === id)

describe('kit status: инвентарь поверх проверок doctor', () => {
  test('U17 --agents=codex: инвентарь только по codex, без вопросов', () => {
    const r = statusRun(project(), {}, ['--agents', 'codex'])
    assert.equal(r.code, 0, r.stdout)
    assert.deepEqual(r.report().agents, ['codex'])
    for (const c of r.report().components) assert.equal(c.agent, 'codex', c.id)
  })

  test('U18 kit.agents задаёт состав без вопросов', () => {
    const root = project()
    write(root, CONFIG, JSON.stringify({ kit: { agents: ['opencode'] } }))
    const r = statusRun(root)
    assert.equal(r.code, 0, r.stdout)
    assert.deepEqual(r.report().agents, ['opencode'])
    assert.deepEqual([...new Set(r.report().components.map((c: { agent: string }) => c.agent))], ['opencode'])
  })

  test('U19 без флага и конфига агенты определяются по файлам', () => {
    const r = statusRun(project())
    assert.equal(r.code, 0, r.stdout)
    assert.deepEqual(r.report().agents, ['claude', 'codex', 'opencode'])
  })

  test('U20 настроенный проект даёт полный инвентарь и код 0', () => {
    const root = project()
    editJson(root, SETTINGS, doc => { doc.enabledPlugins['kit@ai-dev-kit'] = false })
    const sha = 'c'.repeat(40)
    write(root, `${KIT}/.git`, 'gitdir: fixture\n')
    const r = statusRun(root, { on: line => line === `git -C ${join(root, KIT)} rev-parse HEAD` ? { stdout: `${sha}\n` } : undefined })
    assert.equal(r.code, 0, r.stdout)
    assert.equal(r.report().result, 'ok')
    assert.equal(r.report().version.kit, sha)
    const layers = new Set(r.report().components.map((c: { layer: string }) => c.layer))
    assert.deepEqual([...layers].sort(), ['confirmed', 'written'])
    assert.equal(component(r.report(), 'claude:written:plugin:kit@ai-dev-kit').state, 'disabled')
    assert.ok(component(r.report(), 'claude:written:marketplace'), 'записанные компоненты в инвентаре')
    assert.ok(component(r.report(), 'claude:confirmed:cli'), 'подтверждаемые компоненты в инвентаре')
  })

  test('читаемый конфиг с устаревшей записью — error, а не «не читается»', () => {
    const root = project()
    editJson(root, SETTINGS, doc => { doc.enabledPlugins['ai-dev-kit@ai-dev-kit'] = true })
    const r = statusRun(root)
    assert.equal(component(r.report(), `claude:written:config:${SETTINGS}:enabledPlugins.ai-dev-kit@ai-dev-kit`).state, 'error')
  })

  test('U21 битый settings.json: status — «не читается» с кодом 0, doctor — error с кодом 1', () => {
    const root = project()
    write(root, SETTINGS, '{ битый json')
    const s = statusRun(root)
    assert.equal(s.code, 0, s.stdout)
    const unreadable = s.report().components.filter((c: { state: string }) => c.state === 'unreadable')
    assert.deepEqual(unreadable.map((c: { id: string }) => c.id), [`claude:written:config:${SETTINGS}`])
    assert.match(unreadable[0].message, /doctor/)
    const d = doctorRun(root)
    assert.equal(d.code, 1)
    assert.equal(d.status(`claude:written:config:${SETTINGS}`), 'error')
  })

  test('U22 вне git-репозитория — код 2', () => {
    const r = statusRun(temp(), { on: line => line.startsWith('git ') ? { code: 128 } : undefined })
    assert.equal(r.code, 2)
    assert.equal(r.report().result, 'blocked')
    assert.match(r.report().reason, /git-репозиторий/)
  })

  test('U23 git без кита — код 2', () => {
    const r = statusRun(temp())
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /ai-dev-kit/)
  })

  test('U24 неверный kit.agents — код 2', () => {
    const root = project()
    write(root, CONFIG, JSON.stringify({ kit: { agents: ['cursor'] } }))
    const r = statusRun(root)
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /kit\.agents.*cursor/)
  })

  test('U25 status не меняет дерево побайтно', () => {
    const root = project()
    const tree = treeSnapshot(root)
    assert.equal(statusRun(root).code, 0)
    assert.deepEqual(treeSnapshot(root), tree)
  })
})
