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
  test('U11 все агенты дают полный порядок argv машины', () => {
    const root = project({ ...chosen('claude', 'codex', 'opencode'), '.prettierrc': '{}' })
    const r = update(root, [], {
      // build-agents-md.sh: обработчик с побочным эффектом (пишет AGENTS.md), команда успешна
      on: line => { if (line === 'bash rules/build-agents-md.sh') put(root, 'AGENTS.md', 'rules') },
    })
    assert.deepEqual(ids(r), [
      'submodule', 'agents-md', 'claude-plugins', 'codex-plugins', 'opencode',
      'hooks', 'dependencies', 'dev-conventions', 'format',
    ])
    // claude-plugins = marketplace-prepare + install недостающих + update включённых;
    // codex-plugins = marketplace upgrade + add; hooks/dependencies/dev-conventions — правила из install-машины.
    // Порядок независимых argv — не контракт (тест-план R10): сверка отсортированного мультимножества, порядок шагов — у ids().
    assert.deepEqual([...r.argv()].sort(), [
      'bash rules/build-agents-md.sh',                 // agents-md (шаг codex)
      'claude plugin marketplace update ai-dev-kit',
      'claude plugin install kit@ai-dev-kit --scope project',
      'claude plugin update quick-actions@ai-dev-kit',
      'claude plugin install pr-flow@ai-dev-kit --scope project',
      'codex plugin marketplace upgrade ai-dev-kit',
      'codex plugin add kit@ai-dev-kit',
      'codex plugin add pr-flow@ai-dev-kit',
      'bash rules/build-agents-md.sh',                 // opencode-шаг (файлы — в applyArtifacts; шаг регенерирует AGENTS.md)
      'bash rules/hooks/install-kit-sync.sh --codex',
      'bash rules/hooks/install-flow-guard.sh --codex',
      'bash rules/hooks/install-pre-push.sh',
      'bash dependencies/install.sh --update',
      'bash defaults/install-dev-conventions.sh',
    ].sort())
    assert.equal(ran(r, 'migrate-legacy-skills'), false)
    assert.equal(ran(r, 'rules/hooks/install-hook.sh'), false)
    assert.equal(ran(r, 'mods/install-mods.sh'), false)         // обёртки-делегаты больше не дёргаются
    assert.equal(ran(r, 'mods/install-codex-plugins.sh'), false)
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
    assert.equal(read(root, SETTINGS), settings)               // канал claude выключен → файл не тронут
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

  test('U15 без CLI claude файлы настраиваются, плагины не зовутся', () => {
    const root = project(chosen('claude'))
    const r = update(root, [], { missing: ['claude'] })
    assert.equal(ran(r, 'claude plugin'), false)              // CLI нет → канал-argv не дёргаются
    assert.equal(r.step('claude-plugins').status, 'skipped')
    assert.match(r.step('claude-plugins').reason, /claude не найден/)
    assert.match(r.step('dependencies').reason, /CLI claude не найден/)
    // Файловая фаза install-машины (buildPlan/applyArtifacts) НЕ зависит от CLI: конфиг проекта настроен.
    assert.match(read(root, SETTINGS), /kit@ai-dev-kit/, 'enabledPlugins записаны файловой фазой')
    assert.equal(r.code, 0)
  })

  test('U16 без CLI codex его канал не вызывается; claude-канал живёт', () => {
    const r = update(project(chosen('claude', 'codex')), [], { missing: ['codex'] })
    assert.equal(ran(r, 'codex plugin'), false)
    assert.match(r.step('codex-plugins').reason, /codex не найден/)
    assert.ok(ran(r, 'claude plugin install kit@ai-dev-kit'))
    assert.ok(ran(r, 'dependencies/install.sh --update'))
  })

  test('U17 format только при изменённом AGENTS.md и Prettier', () => {
    // AGENTS.md меняет ФАЙЛОВАЯ фаза (buildPlan: codex/opencode адаптеры пишут AGENTS.md).
    // claude-агент AGENTS.md не трогает → не изменён → prettier не зовётся.
    const cases = [
      { codex: true, prettier: true, runs: true },   // AGENTS.md переписан файловой фазой + Prettier есть
      { codex: true, prettier: false, runs: false }, // изменён, но Prettier нет
      { codex: false, prettier: true, runs: false }, // claude-only: AGENTS.md не менялся
    ]
    for (const { codex, prettier, runs } of cases) {
      const root = project({
        ...chosen(codex ? 'codex' : 'claude'),
        'AGENTS.md': 'old',
        'package.json': prettier ? '{"devDependencies":{"prettier":"3"}}' : '{}',
      })
      const r = update(root, [])
      assert.equal(ran(r, 'npx --no-install prettier --write AGENTS.md'), runs, JSON.stringify({ codex, prettier }))
    }
  })

  test('C2-U20 применение update — ФАЙЛЫ + argv машины; refresh без --scope; флаги сохранены', () => {
    const root = project({ ...chosen('claude', 'codex', 'opencode'), '.prettierrc': '{}' })
    const r = update(root, ['--from-sha', 'aaa'])
    assert.equal(ran(r, 'mods/install-mods.sh'), false)          // обёртки больше не дёргаются
    assert.equal(ran(r, 'mods/install-codex-plugins.sh'), false)
    assert.equal(ran(r, 'mods/install-opencode.sh'), false)
    assert.equal(ran(r, 'migrate-legacy-skills'), false)         // bootstrap:'update' не эмитит migrate
    assert.equal(ran(r, 'rules/hooks/install-hook.sh'), false)   // и не install-hook
    assert.ok(ran(r, 'claude plugin install kit@ai-dev-kit'))    // install-шаг для НЕДОСТАЮЩИХ id
    assert.ok(ran(r, 'claude plugin update quick-actions@ai-dev-kit')) // refresh для УЖЕ включённых — без `--scope`
    assert.equal(r.calls.some(l => l.includes('claude plugin update quick-actions@ai-dev-kit --scope')), false)
    assert.ok(ran(r, 'codex plugin marketplace upgrade ai-dev-kit'))   // refresh-prepare для codex
    assert.ok(ran(r, 'dependencies/install.sh --update'))        // update-режим deps
    assert.ok(ran(r, 'rules/hooks/install-pre-push.sh'))         // hooks subset из bootstrapSteps('update')
    assert.equal(r.step('claude-plugins').status, 'ok')          // шаг-id сохранён
    assert.equal(r.report().restartRequired, true)               // план claude/codex-plugins.restart=true
    // ФАЙЛОВАЯ фаза: applyArtifacts пишет CLAUDE.md (адаптер claude).
    assert.match(read(root, 'CLAUDE.md'), /@\.claude\/ai-dev-kit\/rules\/RULES\.md/)
  })
})

describe('kit update: выбор плагинов', () => {
  test('U18 плагины стека берутся по package.json', () => {
    const r = update(project({ 'package.json': '{"dependencies":{"@nestjs/core":"11"}}' }), ['--agents', 'claude'])
    assert.ok(r.calls.includes('claude plugin install nestjs-best-practices@ai-dev-kit --scope project'))
  })

  test('U19 уже включённый плагин стека обновляется без зависимости', () => {
    const r = update(project({ [SETTINGS]: enabled({ 'angular-best-practices': true }) }), ['--agents', 'claude'])
    assert.ok(r.calls.includes('claude plugin update angular-best-practices@ai-dev-kit'))
  })

  test('U20 явно отключённый плагин не передаётся', () => {
    const settings = enabled({ 'pr-flow': false })
    const root = project({ [SETTINGS]: settings })
    const r = update(root, ['--agents', 'claude'])
    assert.equal(ran(r, 'claude plugin install pr-flow@ai-dev-kit'), false)  // канал claude: pr-flow=false → argv нет
    // Файловая фаза добавляет базовые плагины, но ЯВНОЕ отключение pr-flow сохраняет false (не переустанавливает).
    assert.match(read(root, SETTINGS), /"pr-flow@ai-dev-kit":\s*false/)
  })

  test('U21 отключение в Codex сохраняется', () => {
    const toml = '[plugins."nestjs-best-practices@ai-dev-kit"]\nenabled = false\n'
    const root = project({ '.codex/config.toml': toml, 'package.json': '{"dependencies":{"@nestjs/core":"11"}}' })
    const r = update(root, ['--agents', 'codex'])
    assert.ok(r.calls.includes('codex plugin add kit@ai-dev-kit'))
    assert.equal(ran(r, 'codex plugin add nestjs-best-practices@ai-dev-kit'), false) // явное отключение уважается
    assert.match(read(root, '.codex/config.toml'), /enabled = false/)                // секция цела
  })
})
