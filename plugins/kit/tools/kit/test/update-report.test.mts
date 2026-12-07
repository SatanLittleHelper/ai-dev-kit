import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { chosen, project, update } from './update-support.mts'

// Ре-ключ хендлеров с прежних `bash mods/install-*.sh` на машинные argv `claude/codex plugin …`.
const failClaude = (line: string) => line.startsWith('claude plugin install') ? { code: 1, stderr: 'boom' } : undefined
const failCodex = (line: string) => line.startsWith('codex plugin add') ? { code: 1, stderr: 'boom' } : undefined

describe('kit update: ошибки и отчёт', () => {
  test('U22 сбой шага не останавливает следующие', () => {
    const r = update(project(chosen('claude')), [], { on: failClaude })
    assert.equal(r.code, 1)
    assert.equal(r.step('claude-plugins').status, 'failed')
    assert.match(r.step('claude-plugins').output, /boom/)
    for (const id of ['hooks', 'dependencies', 'dev-conventions']) assert.equal(r.step(id).status, 'ok')
  })

  test('U23 stderr при успехе становится предупреждением', () => {
    const r = update(project(chosen('claude')), [], {
      on: line => line === 'claude plugin install kit@ai-dev-kit --scope project' ? { stderr: 'could not install kit\n' } : undefined,
    })
    assert.equal(r.code, 0)
    assert.equal(r.step('claude-plugins').status, 'ok')
    assert.deepEqual(r.step('claude-plugins').warnings, ['could not install kit'])
  })

  test('U24 команда не делает commit и push', () => {
    const r = update(project(chosen('claude', 'codex', 'opencode')), [], {
      on: line => line === 'git status --short' ? { stdout: ' M CLAUDE.md\n' } : undefined,
    })
    assert.equal(r.calls.some(line => /^git (.* )?(commit|push)\b/.test(line)), false)
  })

  test('U25 отчёт различает обновлённое и добавленное', () => {
    const settings = (...names: string[]) => JSON.stringify({
      enabledPlugins: Object.fromEntries(names.map(name => [`${name}@ai-dev-kit`, true])),
    })
    // стартовый enabled: kit + quick-actions (quick-actions уже был) → добавляются из реестра: pr-flow.
    const root = project({ ...chosen('claude'), '.claude/settings.json': settings('kit', 'quick-actions') })
    const r = update(root, [], {
      on: line => line === 'git status --short' ? { stdout: ' M .claude/settings.json\n?? x\n' } : undefined,
    })
    assert.deepEqual(r.report().submodule, { before: 'aaa', after: 'bbb' })
    assert.deepEqual(r.report().addedPlugins, ['pr-flow@ai-dev-kit'])
    assert.deepEqual(r.report().changedFiles, [' M .claude/settings.json', '?? x'])
  })

  test('U26 перезапуск требуется после установки плагинов', () => {
    assert.equal(update(project(chosen('claude'))).report().restartRequired, true)
    assert.equal(update(project(chosen('opencode'))).report().restartRequired, false)
  })

  test('U27 JSON по умолчанию, текст по --text', () => {
    const options = { missing: ['claude'], on: failCodex }
    const json = update(project(chosen('claude', 'codex')), [], options)
    const text = update(project(chosen('claude', 'codex')), ['--text'], options)
    assert.equal(json.code, 1)
    assert.equal(text.code, json.code)
    assert.equal(json.step('codex-plugins').status, 'failed')
    assert.equal(json.step('dependencies').status, 'skipped')
    assert.match(text.stdout, /codex-plugins: failed \(.*код 1\)/)
    assert.match(text.stdout, /dependencies: skipped \(CLI claude не найден\)/)
    assert.match(text.stdout, /boom/)
  })
})

describe('kit update: найденное ревью', () => {
  test('marketplace обновляется до установки плагинов, и его сбой не роняет шаг', () => {
    const r = update(project(chosen('claude')), [], {
      on: line => line.startsWith('claude plugin marketplace update') ? { code: 1, stderr: 'unknown marketplace' } : undefined,
    })
    const refreshed = r.calls.findIndex(line => line.startsWith('claude plugin marketplace update'))
    assert.ok(refreshed >= 0 && refreshed < r.calls.findIndex(line => line.startsWith('claude plugin install')))
    assert.equal(r.step('claude-plugins').status, 'ok')
    assert.deepEqual(r.step('claude-plugins').warnings, ['unknown marketplace'])
  })

  test('сбой одной команды не пропускает остальные в том же шаге', () => {
    const r = update(project(chosen('claude')), [], {
      on: line => line === 'bash rules/hooks/install-kit-sync.sh' ? { code: 1, stderr: 'boom' } : undefined,
    })
    assert.equal(r.step('hooks').status, 'failed')
    assert.ok(r.calls.includes('bash rules/hooks/install-pre-push.sh'))
  })

  test('повреждённый settings.json останавливает команду до обновления submodule', () => {
    const r = update(project({ ...chosen('claude'), '.claude/settings.json': '{ broken' }))
    assert.equal(r.code, 2)
    assert.match(r.report().reason, /settings\.json/)
    assert.deepEqual(r.calls, ['git rev-parse --show-toplevel'])
  })

  test('когда все плагины отключены, шаг пропущен и перезапуск не нужен', () => {
    // отключены ВСЕ каналенесущие codex-записи (kit + pr-flow) → prepare остаётся, команды пусты → skipped
    const toml = '[plugins."kit@ai-dev-kit"]\nenabled = false\n[plugins."pr-flow@ai-dev-kit"]\nenabled = false\n'
    const r = update(project({ ...chosen('codex'), '.codex/config.toml': toml }))
    assert.equal(r.step('codex-plugins').status, 'skipped')
    assert.equal(r.report().restartRequired, false)
  })
})
