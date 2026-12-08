import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { doctorRun, editJson, editText, installedProject, KIT, read, removeHook, sh, write } from './doctor-support.mts'

const SETTINGS = '.claude/settings.json'

describe('doctor: паритет с установщиками', () => {
  function runInstalled(root: string) {
    const ids = (agent: string) => {
      const path = `.git/doctor-state.${agent}`
      return existsSync(join(root, path)) ? [...new Set(read(root, path).trim().split('\n').filter(Boolean))] : []
    }
    return doctorRun(root, { claude: ids('claude').map(id => ({ id, scope: 'user' })), codex: ids('codex') })
  }

  test('I1: проект после установщиков чист', () => {
    const r = runInstalled(installedProject())
    assert.deepEqual(r.problems().filter((c: { layer: string }) => c.layer === 'written'), [])
    assert.deepEqual(r.report().agents, ['claude', 'codex', 'opencode'])
    for (const agent of ['claude', 'codex']) {
      assert.equal(r.status(`${agent}:confirmed:installed:kit@ai-dev-kit`), 'ok')
    }
  })

  test('I2: предложенное действие даёт чистый отчёт', () => {
    const machine = installedProject()
    const key = 'kit@ai-dev-kit'
    const state = '.git/doctor-state.codex'
    write(machine, state, read(machine, state).split('\n').filter(id => id !== key).join('\n') + '\n')
    const installedId = `codex:confirmed:installed:${key}`
    const brokenMachine = runInstalled(machine)
    assert.equal(brokenMachine.status(installedId), 'error')
    const missing = brokenMachine.find(installedId)
    const [command, path, ...args] = missing.fix.split(' ')
    assert.equal(command, 'bash')
    sh(machine, path.slice(KIT.length + 1), ...args)
    const fixedMachine = runInstalled(machine)
    assert.equal(fixedMachine.status(installedId), 'ok')
    assert.deepEqual(fixedMachine.problems(), [])
    assert.equal(existsSync(join(machine, '.git/doctor-state.git-update')), false)

    for (const [id, breakIt] of [
      ['claude:written:import', (root: string) => editText(root, 'CLAUDE.md', `@${KIT}/rules/RULES.md`)],
      ['claude:written:hook:PreToolUse:enforce-commit-rules.js',
        (root: string) => removeHook(root, SETTINGS, 'PreToolUse', 'enforce-commit-rules.js')],
      ['claude:written:hook:SessionStart:kit-sync.js', (root: string) => removeHook(root, SETTINGS, 'SessionStart', 'kit-sync.js')],
      ['codex:written:hook:Stop:flow-guard.js', (root: string) => removeHook(root, '.codex/hooks.json', 'Stop', 'flow-guard.js')],
      ['claude:written:marketplace', (root: string) => editJson(root, SETTINGS, d => delete d.extraKnownMarketplaces['ai-dev-kit'])],
      ['claude:written:plugin:pr-flow@ai-dev-kit',
        (root: string) => editJson(root, SETTINGS, d => delete d.enabledPlugins['pr-flow@ai-dev-kit'])],
      ['codex:written:plugin:pr-flow@ai-dev-kit',
        (root: string) => editText(root, '.codex/config.toml', '[plugins."pr-flow@ai-dev-kit"]\nenabled = true\n')],
      ['codex:written:agents-md', (root: string) => write(root, 'AGENTS.md', '# x\n')],
      ['opencode:written:command:roadmap', (root: string) => editJson(root, 'opencode.jsonc', d => delete d.commands.roadmap)],
      ['claude:written:dependency:superpowers@superpowers-marketplace',
        (root: string) => editJson(root, SETTINGS, d => delete d.enabledPlugins['superpowers@superpowers-marketplace'])],
    ] as const) {
      const root = installedProject()
      breakIt(root)
      const diagnosis = runInstalled(root)
      assert.equal(diagnosis.status(id), 'error', id)
      const broken = diagnosis.find(id)
      const [bash, path, ...args] = broken.fix.split(' ')
      assert.equal(bash, 'bash', id)
      // С C2 setup.sh — бутстрап `kit install`, которой в не-TTY требует явный состав агентов.
      const bootstrapArgs = path.endsWith('setup.sh') ? ['--agents', 'claude'] : []
      sh(root, path.slice(KIT.length + 1), ...args, ...bootstrapArgs)
      const fixed = runInstalled(root)
      assert.equal(fixed.status(id), 'ok', id)
      assert.deepEqual(fixed.problems(), [], id)
      assert.equal(existsSync(join(root, '.git/doctor-state.git-update')), false)
    }
  })
})
