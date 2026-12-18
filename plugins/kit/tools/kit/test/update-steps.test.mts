import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { chosen, project, put, read, update } from './update-support.mts'

const SETTINGS = '.claude/settings.json'
const enabled = (plugins: Record<string, boolean>) => JSON.stringify({
  enabledPlugins: Object.fromEntries(Object.entries(plugins).map(([id, on]) => [`${id}@ai-dev-kit`, on])),
})
const ids = (r: ReturnType<typeof update>) => r.report().steps.map((s: { id: string }) => s.id)
const ran = (r: ReturnType<typeof update>, part: string) => r.calls.some(line => line.includes(part))

describe('kit update: состав шагов', () => {
  test('U11 все агенты дают полный порядок шагов', () => {
    const root = project({ ...chosen('claude', 'codex', 'opencode'), '.prettierrc': '{}' })
    const r = update(root, [], {
      on: line => { if (line === 'bash rules/build-agents-md.sh') put(root, 'AGENTS.md', 'rules') },
    })
    // обработчик с побочным эффектом возвращает undefined, команда считается успешной
    assert.deepEqual(ids(r), [
      'submodule', 'agents-md', 'claude-plugins', 'codex-plugins', 'opencode',
      'hooks', 'dependencies', 'dev-conventions', 'lint-configs', 'pr-flow-keys', 'format',
    ])
    assert.deepEqual(r.scripts(), [
      'bash rules/build-agents-md.sh',
      'bash mods/install-mods.sh kit quick-actions',
      'bash mods/install-codex-plugins.sh kit',
      'bash mods/install-opencode.sh',
      'bash rules/hooks/remove-commit-rules.sh',
      'bash rules/hooks/install-kit-sync.sh --codex',
      'bash rules/hooks/install-flow-guard.sh --codex',
      'bash rules/hooks/install-pre-push.sh',
      'bash dependencies/install.sh --update',
      'bash defaults/install-dev-conventions.sh',
    ])
    assert.equal(ran(r, 'migrate-legacy-skills'), false)
    assert.equal(r.step('format').status, 'ok')
  })

  test('U12 исключённый агент не получает своих шагов, установленное остаётся', () => {
    const settings = enabled({ kit: true })
    const root = project({ ...chosen('codex', 'opencode'), [SETTINGS]: settings })
    const r = update(root)
    for (const id of ['claude-plugins', 'dependencies']) {
      assert.equal(r.step(id).status, 'skipped')
      assert.ok(r.step(id).reason)
    }
    assert.equal(ran(r, 'install-mods'), false)
    assert.equal(ran(r, 'claude plugin'), false)
    assert.equal(ran(r, 'dependencies/install.sh'), false)
    assert.equal(read(root, SETTINGS), settings)
  })

  test('U13 только opencode: из хуков остаётся pre-push', () => {
    const r = update(project(chosen('opencode')))
    assert.deepEqual(r.scripts().filter(line => line.includes('hooks/')), ['bash rules/hooks/install-pre-push.sh'])
    assert.equal(r.step('agents-md').status, 'skipped')
    assert.equal(r.step('codex-plugins').status, 'skipped')
  })

  test('U14 только claude: хуки без --codex даже при .codex/hooks.json', () => {
    const r = update(project({ ...chosen('claude'), '.codex/hooks.json': '{}' }))
    assert.equal(r.step('hooks').status, 'ok')
    assert.equal(ran(r, '--codex'), false)
  })

  test('U15 без CLI claude файлы проекта всё равно настраиваются', () => {
    const r = update(project(chosen('claude')), [], { missing: ['claude'] })
    assert.ok(ran(r, 'mods/install-mods.sh'))
    assert.equal(ran(r, 'claude plugin'), false)
    assert.equal(r.step('dependencies').status, 'skipped')
    assert.match(r.step('claude-plugins').reason, /claude не найден/)
    assert.equal(r.code, 0)
  })

  test('U16 без CLI codex обновление его marketplace не вызывается', () => {
    const r = update(project(chosen('claude', 'codex')), [], { missing: ['codex'] })
    assert.ok(ran(r, 'mods/install-codex-plugins.sh'))
    assert.equal(ran(r, 'codex plugin marketplace upgrade'), false)
    assert.match(r.step('codex-plugins').reason, /codex не найден/)
    assert.ok(ran(r, 'claude plugin update kit@ai-dev-kit'))
    assert.ok(ran(r, 'dependencies/install.sh --update'))
  })

  test('U17 format только при изменённом AGENTS.md и Prettier', () => {
    const cases = [
      { changes: true, prettier: true, runs: true },
      { changes: true, prettier: false, runs: false },
      { changes: false, prettier: true, runs: false },
    ]
    for (const { changes, prettier, runs } of cases) {
      const root = project({
        ...chosen('codex'),
        'AGENTS.md': 'old',
        'package.json': prettier ? '{"devDependencies":{"prettier":"3"}}' : '{}',
      })
      const r = update(root, [], {
        on: line => { if (changes && line === 'bash rules/build-agents-md.sh') put(root, 'AGENTS.md', 'new') },
      })
      assert.equal(ran(r, 'npx --no-install prettier --write AGENTS.md'), runs, JSON.stringify({ changes, prettier }))
    }
  })
})

describe('kit update: выбор плагинов', () => {
  test('U18 плагины стека берутся по package.json', () => {
    const r = update(project({ 'package.json': '{"dependencies":{"@nestjs/core":"11"}}' }), ['--agents', 'claude'])
    assert.ok(r.calls.includes('bash mods/install-mods.sh kit quick-actions nestjs-best-practices'))
  })

  test('U19 уже включённый плагин стека обновляется без зависимости', () => {
    const r = update(project({ [SETTINGS]: enabled({ 'angular-best-practices': true }) }), ['--agents', 'claude'])
    assert.ok(r.calls.includes('bash mods/install-mods.sh kit quick-actions angular-best-practices'))
    assert.ok(ran(r, 'claude plugin update angular-best-practices@ai-dev-kit'))
  })

  test('U20 явно отключённый плагин не передаётся', () => {
    const settings = enabled({ 'quick-actions': false })
    const root = project({ [SETTINGS]: settings })
    const r = update(root, ['--agents', 'claude'])
    assert.ok(r.calls.includes('bash mods/install-mods.sh kit'))
    assert.equal(ran(r, 'quick-actions'), false)
    assert.equal(read(root, SETTINGS), settings)
  })

  test('U21 отключение в Codex сохраняется', () => {
    const toml = '[plugins."nestjs-best-practices@ai-dev-kit"]\nenabled = false\n'
    const r = update(project({
      '.codex/config.toml': toml,
      'package.json': '{"dependencies":{"@nestjs/core":"11"}}',
    }), ['--agents', 'codex'])
    assert.ok(r.calls.includes('bash mods/install-codex-plugins.sh kit'))
  })
})

describe('kit update: гонка обновления marketplace в Codex', () => {
  const CONFLICT = 'Failed to upgrade marketplace `ai-dev-kit`: installed marketplace `ai-dev-kit` changed while auto-upgrade was in flight'

  test('U22 conflict «changed while in flight» ретраится однократно и шаг становится ok', () => {
    let attempts = 0
    const r = update(project(chosen('claude', 'codex')), [], {
      on: line => {
        if (line !== 'codex plugin marketplace upgrade ai-dev-kit') return undefined
        attempts += 1
        return attempts === 1 ? { code: 1, stderr: CONFLICT } : undefined
      },
    })
    assert.equal(attempts, 2)
    assert.equal(r.step('codex-plugins').status, 'ok')
    assert.equal(r.report().result, 'ok')
  })

  test('U23 другая ошибка upgrade не ретраится и остаётся failed', () => {
    let attempts = 0
    const r = update(project(chosen('claude', 'codex')), [], {
      on: line => {
        if (line !== 'codex plugin marketplace upgrade ai-dev-kit') return undefined
        attempts += 1
        return { code: 1, stderr: 'network unreachable' }
      },
    })
    assert.equal(attempts, 1)
    assert.equal(r.step('codex-plugins').status, 'failed')
    assert.match(r.step('codex-plugins').reason, /network unreachable|код 1/)
  })
})
