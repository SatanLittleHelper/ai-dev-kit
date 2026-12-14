import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { chosen, project, put, update } from './update-support.mts'

const fail = (script: string) => (line: string) =>
  line.startsWith(`bash ${script}`) ? { code: 1, stderr: 'boom' } : undefined

describe('kit update: ошибки и отчёт', () => {
  test('U22 сбой шага не останавливает следующие', () => {
    const r = update(project(chosen('claude')), [], { on: fail('mods/install-mods.sh') })
    assert.equal(r.code, 1)
    assert.equal(r.step('claude-plugins').status, 'failed')
    assert.match(r.step('claude-plugins').output, /boom/)
    for (const id of ['hooks', 'dependencies', 'dev-conventions']) assert.equal(r.step(id).status, 'ok')
  })

  test('U23 stderr при успехе становится предупреждением', () => {
    const r = update(project(chosen('claude')), [], {
      on: line => line.startsWith('bash mods/install-mods.sh') ? { stderr: 'could not install kit\n' } : undefined,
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
    const root = project({ ...chosen('claude'), '.claude/settings.json': settings('kit') })
    const r = update(root, [], {
      on: line => {
        if (line.startsWith('bash mods/install-mods.sh')) put(root, '.claude/settings.json', settings('kit', 'quick-actions'))
        if (line === 'git status --short') return { stdout: ' M .claude/settings.json\n?? x\n' }
      },
    })
    assert.deepEqual(r.report().submodule, { before: 'aaa', after: 'bbb' })
    assert.deepEqual(r.report().addedPlugins, ['quick-actions@ai-dev-kit'])
    assert.deepEqual(r.report().changedFiles, [' M .claude/settings.json', '?? x'])
  })

  test('U26 перезапуск требуется после установки плагинов', () => {
    assert.equal(update(project(chosen('claude'))).report().restartRequired, true)
    assert.equal(update(project(chosen('opencode'))).report().restartRequired, false)
  })

  test('U27 JSON по умолчанию, текст по --text', () => {
    const options = { missing: ['claude'], on: fail('mods/install-codex-plugins.sh') }
    const json = update(project(chosen('claude', 'codex')), [], options)
    const text = update(project(chosen('claude', 'codex')), ['--text'], options)
    assert.equal(json.code, 1)
    assert.equal(text.code, json.code)
    assert.equal(json.step('codex-plugins').status, 'failed')
    assert.equal(json.step('dependencies').status, 'skipped')
    assert.match(text.stdout, /codex-plugins: failed \(.*код 1\)/)
    assert.match(text.stdout, /pr-flow-keys: ok/)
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
    assert.ok(refreshed < r.calls.findIndex(line => line.startsWith('bash mods/install-mods.sh')))
    assert.equal(r.step('claude-plugins').status, 'ok')
    assert.deepEqual(r.step('claude-plugins').warnings, ['unknown marketplace'])
  })

  test('сбой одной команды не пропускает остальные в том же шаге', () => {
    const r = update(project(chosen('claude')), [], { on: fail('rules/hooks/install-kit-sync.sh') })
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
    const toml = '[plugins."kit@ai-dev-kit"]\nenabled = false\n'
    const r = update(project({ ...chosen('codex'), '.codex/config.toml': toml }))
    assert.equal(r.step('codex-plugins').status, 'skipped')
    assert.equal(r.report().restartRequired, false)
  })
})

describe('kit update: результат по компонентам', () => {
  const row = (r: ReturnType<typeof update>, id: string, channel = 'claude') =>
    r.report().components.find((c: { id: string; channel: string }) => c.id === id && c.channel === channel)

  test('обновлённые плагины названы, перезапуск нужен их агенту', () => {
    const r = update(project(chosen('claude')))
    assert.equal(row(r, 'kit').status, 'updated')
    assert.deepEqual(r.report().restartAgents, ['claude'])
    assert.deepEqual(r.report().remaining, [])
  })

  test('без CLI плагин не «обновлён», а пропущен', () => {
    const r = update(project(chosen('claude')), [], { missing: ['claude'] })
    assert.equal(row(r, 'kit').status, 'skipped')
    assert.match(row(r, 'kit').reason, /claude не найден/)
    assert.deepEqual(r.report().restartAgents, [])
    assert.equal(r.report().restartRequired, false)
    assert.ok(r.report().remaining.some((line: string) => line.includes('claude')))
  })

  test('сбой одного плагина не помечает остальные, повтор назван', () => {
    const r = update(project(chosen('claude')), [], {
      on: line => line === 'claude plugin update quick-actions@ai-dev-kit' ? { code: 1, stderr: 'boom' } : undefined,
    })
    assert.equal(row(r, 'quick-actions').status, 'failed')
    assert.equal(row(r, 'kit').status, 'updated')
    assert.ok(r.report().remaining.some((line: string) => line.endsWith('main.mts update --agents claude')))
  })

  test('упавший шаг вне плагинов тоже попадает в оставшиеся действия', () => {
    const r = update(project(chosen('claude')), [], { on: fail('rules/hooks/install-pre-push.sh') })
    assert.ok(r.report().remaining.some((line: string) => line.startsWith('hooks:')))
  })

  test('отключённый плагин помечен пропущенным', () => {
    const settings = JSON.stringify({ enabledPlugins: { 'quick-actions@ai-dev-kit': false } })
    const r = update(project({ ...chosen('claude'), '.claude/settings.json': settings }))
    assert.equal(row(r, 'quick-actions').reason, 'отключён в проекте')
  })

  test('--text перечисляет обновлённое и пропущенное', () => {
    const r = update(project(chosen('claude', 'codex')), ['--text'], { missing: ['codex'] })
    assert.match(r.stdout, /обновлено: kit \(claude\), quick-actions \(claude\)/)
    assert.match(r.stdout, /пропущено: kit \(codex\)/)
  })
})
