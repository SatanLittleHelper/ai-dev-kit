import assert from 'node:assert/strict'
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { Socket } from 'node:net'
import { join } from 'node:path'
import { describe, mock, test } from 'node:test'
import { doctorRun, editJson, editText, KIT, project, removeHook, temp, write } from './doctor-support.mts'

const IMPORT = '@.claude/ai-dev-kit/rules/RULES.md'
// C2 Task 9: чинимые-установкой проверки (plugins/marketplace/hooks/opencode-wiring/dependency) → `kit install`;
// import/agents-md/сборочные шаги остаются в bash-форме. Тест сверяет фактический fix-текст машины.
const installCmd = (agent: string) => `node ${KIT}/plugins/kit/tools/kit/cli/main.mts install --agents ${agent}`

function files(root: string): Record<string, string> {
  return Object.fromEntries(readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(path => statSync(join(root, path)).isFile())
    .sort()
    .map(path => [path, readFileSync(join(root, path), 'utf8')]))
}


function mixed(): string {
  const root = project()
  editText(root, 'CLAUDE.md', IMPORT)
  editJson(root, 'opencode.jsonc', d => { d.plugins = [] })
  return root
}

describe('doctor: действия и чтение', () => {
  test('U24: действие соответствует поломке', () => {
    const absent = doctorRun(project(), { codex: [] })
    assert.equal(absent.find('codex:confirmed:installed:kit@ai-dev-kit').fix, installCmd('codex'))
    const missingFile = project()
    rmSync(join(missingFile, KIT, 'rules/base/naming.md'))
    assert.match(doctorRun(missingFile).find('claude:confirmed:file:rules/base/naming.md').fix, /rules\/base\/naming\.md/)
    for (const [breakIt, id, fix] of [
      [(root: string) => editText(root, 'CLAUDE.md', IMPORT), 'claude:written:import', `bash ${KIT}/setup.sh`],
      [(root: string) => removeHook(root, '.claude/settings.json', 'PreToolUse', 'enforce-commit-rules.js'),
        'claude:written:hook:PreToolUse:enforce-commit-rules.js', installCmd('claude')],
      [(root: string) => removeHook(root, '.codex/hooks.json', 'Stop', 'flow-guard.js'),
        'codex:written:hook:Stop:flow-guard.js', installCmd('codex')],
      [(root: string) => write(root, 'AGENTS.md', '# x\n'), 'codex:written:agents-md', `bash ${KIT}/rules/build-agents-md.sh`],
      [(root: string) => editJson(root, 'opencode.jsonc', d => { d.skills = [] }),
        `opencode:written:skills:./${KIT}/plugins/kit/skills`, installCmd('opencode')],
    ] as const) {
      const root = project()
      breakIt(root)
      const r = doctorRun(root)
      assert.ok(r.find(id), id)
      assert.equal(r.find(id).fix, fix, id)
      if (id === 'claude:written:import') {
        assert.ok(r.find(id).message.includes(IMPORT))
        assert.match(r.find(id).message, /setup\.sh.*может обновить сабмодуль/)
      }
      assert.ok(r.problems().every((c: { fix: string | null }) => c.fix && !/main\.mts update|kit update/.test(c.fix)))
    }
  })

  test('U25: фактическая структура и сводка JSON', () => {
    const report = doctorRun(mixed(), { missing: ['codex'] }).report()
    assert.equal(report.result, 'failed')
    assert.deepEqual(report.agents, ['claude', 'codex', 'opencode'])
    for (const row of report.checks) assert.deepEqual(Object.keys(row), ['id', 'agent', 'layer', 'status', 'message', 'fix'])
    for (const status of ['error', 'warning', 'unchecked', 'ok']) {
      const count = report.checks.filter((c: { status: string }) => c.status === status).length
      assert.ok(count > 0, status)
      assert.equal(report.summary[status], count)
    }
  })

  test('U26: строки, порядок и группировка в тексте', () => {
    const root = mixed()
    editJson(root, 'opencode.jsonc', d => { d.commands = {} })
    const fake = { missing: ['codex'] }
    const report = doctorRun(root, fake).report()
    const text = doctorRun(root, fake, ['--text']).stdout
    const order = ['error', 'warning', 'unchecked', 'ok']
    const lines = order.flatMap(status => report.checks.filter((row: { status: string }) => row.status === status)
      .map((row: { status: string; id: string; message: string }) => `[${row.status}] ${row.id}: ${row.message}`))
    assert.deepEqual(text.split('\n').filter(line => /^\[/.test(line)), lines)
    assert.match(text, /агенты: claude, codex, opencode/)
    const fix = installCmd('opencode')
    assert.equal(text.split(fix).length - 1, 1)
    const group = text.split(`  ${fix}\n`)[1].split(/\n(?=  [^  ])/)[0]
    for (const id of ['roadmap', 'pr-dashboard']) assert.ok(group.includes(`    - opencode:written:command:${id}`))
    for (const status of order) assert.ok(text.includes(`${status} ${report.summary[status]}`))
  })

  test('U27: ничего не меняется и сеть не используется', () => {
    const root = mixed()
    const home = temp()
    write(home, '.codex/config.toml', '[plugins]\n')
    write(home, '.claude/settings.json', '{}\n')
    const previousHome = process.env.HOME
    process.env.HOME = home
    const network = () => { throw new Error('сеть') }
    const fetch = mock.method(globalThis, 'fetch', network)
    const connect = mock.method(Socket.prototype, 'connect', network)
    try {
      const before = [files(root), files(home)]
      const r = doctorRun(root)
      assert.deepEqual([files(root), files(home)], before)
      assert.equal(fetch.mock.callCount() + connect.mock.callCount(), 0)
      const writing = /plugin (install|update|remove|add)|marketplace (add|upgrade)|submodule update|prettier .*--write/
      assert.deepEqual(r.calls.filter(call => writing.test(call.line)), [])
      const lists = r.calls.filter(call => call.line.includes('plugin list'))
      assert.equal(lists.length, 2)
      assert.ok(lists.every(call => call.readOnly === true))
      assert.ok(lists.some(call => call.line === 'codex plugin list --marketplace ai-dev-kit --json'))
      assert.ok(r.calls.every(call => (call.timeout ?? 0) > 0))
    } finally {
      if (previousHome === undefined) delete process.env.HOME
      else process.env.HOME = previousHome
      mock.restoreAll()
    }
  })
})
