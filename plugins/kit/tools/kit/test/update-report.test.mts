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

describe('kit update: C5 отчёт (транспорт и обогащение)', () => {
  test('C5-U9 · id-последовательность шагов и форм warnings/reason сохранены', () => {
    const r = update(project(chosen('claude')), [], {
      // канал claude даёт stderr-warning на успехе; шаг-зависимость падает (reason с кодом)
      on: line => {
        if (line === 'claude plugin install kit@ai-dev-kit --scope project') return { stderr: 'could not install kit\n' }
        if (line === 'bash dependencies/install.sh --update') return { code: 1, stderr: 'nope\n' }
        return undefined
      },
    })
    assert.deepEqual(r.report().steps.map((s: { id: string }) => s.id),
      ['submodule', 'agents-md', 'claude-plugins', 'codex-plugins', 'opencode', 'hooks', 'dependencies', 'dev-conventions', 'format'])
    assert.deepEqual(r.step('claude-plugins').warnings, ['could not install kit']) // warnings — stderr успешных (как execute)
    assert.match(r.step('dependencies').reason as string, /код 1/)                 // failed-шаг: reason содержит код
    assert.equal(r.report().restartRequired, true)                                 // claude-plugins ok → план restart → true
    assert.equal(r.report().result, 'failed')                                      // упавшая зависимость → result failed
  })

  test('C5-U10 · codex marketplace upgrade code:1 → шаг codex-plugins ok (warn), result ok, код 0', () => {
    const r = update(project(chosen('codex')), [], {
      on: line => line === 'codex plugin marketplace upgrade ai-dev-kit' ? { code: 1, stderr: 'no marketplace\n' } : undefined,
    })
    assert.equal(r.code, 0)
    assert.equal(r.step('codex-plugins').status, 'ok')
    assert.ok((r.step('codex-plugins').warnings ?? []).length > 0) // warn non-empty; argv upgrade'а НЕ пиним
    // C5 Task 2: поле components есть и при warn-канале — атрибуция ok-шагов не задета
    const comps = r.report().components as { id: string; channel: string; status: string }[]
    assert.ok(comps.some(c => c.id === 'kit' && c.channel === 'codex' && c.status === 'updated'))
  })

  test('C5-U1 · claude+codex успех: updated per-component по обеим каналам, result ok', () => {
    const r = update(project(chosen('claude', 'codex')), ['--from-sha', 'aaa'])
    const comps = r.report().components as { id: string; channel: string; status: string }[]
    assert.deepEqual([...new Set(comps.map(c => c.id))].sort(), ['kit', 'pr-flow', 'quick-actions']) // без no-artifacts (angular/nestjs/rule)
    assert.ok(comps.some(c => c.id === 'kit' && c.channel === 'claude' && c.status === 'updated'))
    assert.ok(comps.some(c => c.id === 'kit' && c.channel === 'codex' && c.status === 'updated'))
    assert.ok(comps.some(c => c.id === 'pr-flow' && c.channel === 'claude' && c.status === 'updated'))
    assert.ok(comps.some(c => c.id === 'pr-flow' && c.channel === 'codex' && c.status === 'updated'))
    assert.equal(r.report().result, 'ok'); assert.equal(r.code, 0)
    assert.deepEqual(r.report().remaining, [])
    const keys = comps.map(c => `${c.channel}:${c.id}`) // антидубль: ровно одна строка на канал:компонент
    assert.equal(new Set(keys).size, keys.length)
  })

  test('C5-U2 · упавшая команда канала: failed per-компонент + subset-починка, сосед updated', () => {
    const r = update(project(chosen('claude', 'codex')), ['--from-sha', 'aaa'], {
      on: line => line === 'codex plugin add pr-flow@ai-dev-kit' ? { code: 1, stderr: 'boom\n' } : undefined,
    })
    const comps = r.report().components as { id: string; channel: string; status: string; fix?: string }[]
    const pf = comps.find(c => c.channel === 'codex' && c.id === 'pr-flow')!
    assert.equal(pf.status, 'failed'); assert.ok(pf.fix)
    assert.equal(pf.fix, 'kit install pr-flow --agents codex') // литерал спеки/тест-плана (решение владельца)
    assert.ok(comps.find(c => c.id === 'kit' && c.status === 'updated'))
    const keys2 = comps.map(c => `${c.channel}:${c.id}`) // failed-компонент не дублируется updated-строкой
    assert.equal(new Set(keys2).size, keys2.length)
    assert.equal(comps.filter(c => c.channel === 'codex' && c.id === 'pr-flow').length, 1)
    assert.equal(r.report().result, 'failed'); assert.equal(r.code, 1)
    assert.equal(r.step('codex-plugins').status, 'failed')
  })

  test('C5-U3 · канал не выбран → в блоке нет ни одной codex-строки; legacy шаг skipped', () => {
    const r = update(project(chosen('claude')), ['--from-sha', 'aaa'])
    const comps = r.report().components as { channel: string }[]
    assert.equal(comps.every(c => c.channel !== 'codex'), true)
    assert.ok(comps.some(c => c.channel === 'claude'))
    assert.equal(r.step('codex-plugins').status, 'skipped')
  })

  test('C5-U4 · disabled в выбранном канале = skipped, CLI-шага нет, код 0', () => {
    const reg = JSON.stringify({ version: 1, components: [
      { id: 'kit', kind: 'skill-plugin', source: './plugins/kit' },
      { id: 'pr-flow', kind: 'mod', source: './mods/pr-flow', delivery: { claude: false } },
      { id: 'rule:RULES', kind: 'rule', source: './rules/RULES.md', imports: ['core.md'] },
    ] })
    const r = update(project({ ...chosen('claude'), '.claude/ai-dev-kit/registry/components.json': reg }), ['--from-sha', 'aaa'])
    const pf = (r.report().components as { id: string; status: string }[]).find(c => c.id === 'pr-flow')!
    assert.equal(pf.status, 'skipped')
    assert.equal(r.calls.some(l => l.includes('claude plugin install pr-flow') || l.includes('claude plugin update pr-flow')), false)
    assert.equal(r.code, 0)
  })

  test('C5-U5 · opencode-артефакты без CLI-шагов → updated через файловую фазу', () => {
    const r = update(project(chosen('claude', 'opencode')), ['--from-sha', 'aaa'])
    const comps = r.report().components as { id: string; channel: string; status: string }[]
    const oc = comps.filter(c => c.channel === 'opencode')
    assert.ok(oc.length > 0) // kit (skillsFrom) и quick-actions (source) — каналенесущие для opencode
    assert.ok(oc.every(c => c.status === 'updated')) // written ∋ opencode.jsonc/AGENTS.md — канал-уровень
    assert.equal(comps.every(c => c.channel !== 'codex'), true)
    // assert restartAgents — добавляется в Task 4 (инвариант зелёного на границе задачи)
  })

  test('C5-U7a · workflow: применённый диапазон, значимые пути, cap-слайс в тексте', () => {
    const gitLog = '__C__feat: правила\nrules/core.md\n\n__C__docs: readme\nREADME.md\n\n__C__fix: скилл-1\nplugins/kit/skills/a/SKILL.md\n\n__C__fix: скилл-2\nplugins/kit/skills/b/SKILL.md\n\n__C__fix: скилл-3\nplugins/kit/skills/c/SKILL.md\n\n__C__fix: скилл-4\nplugins/kit/skills/d/SKILL.md\n\n__C__fix: скилл-5\nplugins/kit/skills/e/SKILL.md\n\n'
    const on = (line: string) => line.includes(' show aaa:registry/components.json') ? { stdout: '{"version":1,"components":[]}' }
      : line.includes(' merge-base ') ? { stdout: 'aaa\n' }
      : line.includes('--name-only') ? (line.includes('aaa..aaa') ? { stdout: gitLog } : { code: 9 }) : undefined // range before..after из контракта
    const r = update(project(chosen('claude')), ['--from-sha', 'aaa'], { on })
    const wf = r.report().workflow as { significant: string[]; rewritten?: boolean; note?: string }
    assert.deepEqual(wf.significant, ['feat: правила', 'fix: скилл-1', 'fix: скилл-2', 'fix: скилл-3', 'fix: скилл-4', 'fix: скилл-5'])
    assert.equal(wf.rewritten, undefined); assert.equal(wf.note, undefined)
    assert.equal(r.report().submodule.before, 'aaa'); assert.equal(r.report().submodule.after, 'aaa') // fake head на один сдвиг; диапазон доказываем argv log ниже
    const text = update(project(chosen('claude')), ['--from-sha', 'aaa', '--text'], { on }).stdout
    assert.match(text, /правила и workflow/)
    assert.ok(text.includes('feat: правила') && !text.includes('docs: readme'))
    assert.ok(/и ещё [0-9]+/.test(text)) // cap=5 из шести значимых → «и ещё 1»
  })

  test('C5-U6 · run1 failed → run2 ok: та же компонента updated, remaining пустеет, steps без failed', () => {
    const root = project(chosen('claude', 'codex'))
    const r1 = update(root, ['--from-sha', 'aaa'], {
      on: line => line === 'codex plugin add pr-flow@ai-dev-kit' ? { code: 1, stderr: 'boom' } : undefined,
    })
    assert.equal(r1.code, 1)
    const r2 = update(root, ['--from-sha', 'aaa']) // повтор: починенный стаб (add → 0), рестарт-планы ok
    assert.equal(r2.code, 0)
    const comps = r2.report().components as { id: string; channel: string; status: string }[]
    assert.equal(comps.find(c => c.channel === 'codex' && c.id === 'pr-flow')!.status, 'updated')
    assert.deepEqual(r2.report().remaining, [])
    assert.equal(r2.report().steps.some((x: { status: string }) => x.status === 'failed'), false)
    assert.deepEqual(r2.report().restartAgents, ['claude', 'codex'])
    const text = update(root, ['--from-sha', 'aaa', '--text']).stdout
    assert.match(text, /Перезапустите: claude, codex/)
  })

  test('C5-U8 · --text без дублей, с приоритетом restartAgents и шапкой результата', () => {
    const ok = update(project(chosen('claude', 'codex')), ['--from-sha', 'aaa', '--text'])
    assert.ok(ok.stdout.startsWith('результат: '))
    assert.match(ok.stdout, /Перезапустите: claude, codex/)
    assert.equal(/перезапустите агента/i.test(ok.stdout), false) // legacy-строка подавлена
    assert.ok(ok.stdout.includes('компоненты:'))

    const bad = update(project(chosen('claude', 'codex')), ['--from-sha', 'aaa', '--text'], {
      on: line => line === 'codex plugin add pr-flow@ai-dev-kit' ? { code: 1, stderr: 'boom' } : undefined,
    })
    assert.ok(bad.stdout.startsWith('результат: '))
    const occurrences = bad.stdout.split('kit install pr-flow --agents codex').length - 1
    assert.equal(occurrences, 1) // литерал ровно один раз — в failed-строке компонентов
    assert.equal(bad.stdout.includes('осталось сделать'), false) // дедуп: больше печатать нечего
    assert.match(bad.stdout, /Перезапустите: claude/) // codex-шаг failed → только claude
    const badJson = update(project(chosen('claude', 'codex')), ['--from-sha', 'aaa'], {
      on: line => line === 'codex plugin add pr-flow@ai-dev-kit' ? { code: 1, stderr: 'boom' } : undefined,
    })
    assert.deepEqual(badJson.report().remaining, ['kit install pr-flow --agents codex']) // JSON-поле — всегда
  })

  test('C5-U7b · old-объект 128 → workflow.note про историю, components живые, коды не тронуты', () => {
    const r = update(project(chosen('claude')), ['--from-sha', 'aaa'], {
      on: line => line.includes(' show aaa:registry/components.json') ? { code: 128, stderr: 'fatal: bad object' } : undefined,
    })
    assert.equal(r.code, 0); assert.equal(r.report().result, 'ok')
    assert.match(r.report().workflow.note, /история недоступна/)
    assert.deepEqual(r.report().workflow.significant, [])
    assert.ok((r.report().components as { status: string }[]).some(c => c.status === 'updated')) // old-объект не гейтит атрибуцию
    assert.equal(r.calls.some(l => l.includes(' merge-base ')), false) // без old — и разбора не зовём
  })
})
