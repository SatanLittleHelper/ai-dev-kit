import assert from 'node:assert/strict'
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { installProject, writeRegistry, KIT } from './install-support.mts'
import { installedListing } from '../src/doctor/installed.mts'
import type { Runner } from '../src/update.mts'

// Полная цепочка правил обязательна: адаптеры codex/opencode собирают AGENTS.md (иначе buildPlan бросает
// «rule:RULES.imports»). claude-канал правил не требует, но без них компоненты ушли бы в no-artifacts.
const rules = () => [
  { id: 'rule:RULES', kind: 'rule', source: './rules/RULES.md', imports: ['core.md'] },
  { id: 'rule:core', kind: 'rule', source: './rules/core.md' },
]

// Runner с управляемым `plugin list`: git-root стабилен как в install-set, канал отвечает doctor-схемой.
const runner = (lists: Record<string, { code?: number; stdout: string }>, gitRoot = ''): { runner: Runner; calls: string[] } => {
  const calls: string[] = []
  return {
    calls,
    runner: {
      has: () => true,
      run: (c, a) => {
        calls.push([c, ...a].join(' '))
        if (c === 'git') return { code: 0, stdout: gitRoot ? `${gitRoot}\n` : '', stderr: '' }
        const key = c === 'claude' ? 'claude' : c === 'codex' ? 'codex' : ''
        if (a[0] === 'plugin' && a[1] === 'list' && key && lists[key]) return { code: lists[key].code ?? 0, stdout: lists[key].stdout, stderr: '' }
        return { code: 0, stdout: '', stderr: '' }
      },
    },
  }
}
const claudeKit = () => {
  const root = installProject()
  writeRegistry(join(root, KIT), [{ id: 'kit', kind: 'skill-plugin', source: './plugins/kit' }, ...rules()])
  return root
}
const kitOf = (out: { stdout: string }) => JSON.parse(out.stdout).components.find((c: { id: string }) => c.id === 'kit')

test('C3-U1: плагин в списке машины → confirmed ok, код 0', () => {
  const root = claudeKit()
  const { runner: r } = runner({ claude: { stdout: '[{"id":"kit@ai-dev-kit","scope":"user"}]' } })
  const out = dispatch(['install', '--agents', 'claude'], root, r)
  assert.equal(out.code, 0)
  const env = JSON.parse(out.stdout)
  assert.equal(kitOf(out).confirmed, 'ok')
  assert.equal(env.summary.failed, 0)
  assert.ok(env.summary.installed >= 1)
  // C5-контракт:Transport-наблюдения (stdout/stderr) НЕ протекают в install JSON — набор ключей ok-шага прежний.
  assert.deepEqual(Object.keys(env.steps.find((x: { status: string }) => x.status === 'ok')), ['command', 'status', 'warnings'])
})

test('C3-U3: нет CLI → unchecked с причиной, код не меняется, list не дёргается', () => {
  const root = claudeKit()
  const calls: string[] = []
  const noCli: Runner = { has: () => false, run: (c, a) => { calls.push([c, ...a].join(' ')); return { code: 0, stdout: '', stderr: '' } } }
  const out = dispatch(['install', '--agents', 'claude'], root, noCli)
  assert.equal(out.code, 0)
  const kit = kitOf(out)
  assert.equal(kit.confirmed, 'unchecked')
  assert.match(kit.confirmedReason, /не найден/)
  assert.equal(calls.some(l => /plugin list/.test(l)), false)
})

test('C3-U2: шаг ok, плагина нет в списке → confirmed failed, код 1, fix subset', () => {
  const root = claudeKit()
  const { runner: r } = runner({ claude: { stdout: '[]' } })
  const out = dispatch(['install', '--agents', 'claude'], root, r)
  assert.equal(out.code, 1)
  const env = JSON.parse(out.stdout)
  const kit = kitOf(out)
  assert.equal(kit.confirmed, 'failed')
  assert.match(kit.fix, /install kit --agents claude/)
  assert.ok(env.steps.some((s: { status: string }) => s.status === 'ok')) // шаги не откачены
})

test('C3-U6: opencode-файлы (проверка без plugin list)', () => {
  const make = () => {
    const root = installProject()
    writeRegistry(join(root, KIT), [{ id: 'kit', kind: 'skill-plugin', source: './plugins/kit', delivery: { opencode: { skillsFrom: './plugins/kit/skills' } } }, ...rules()])
    return root
  }
  const { runner: r, calls } = runner({})
  const ok = dispatch(['install', '--agents', 'opencode'], make(), r)
  assert.equal(JSON.parse(ok.stdout).components.find((c: { id: string }) => c.id === 'kit').confirmed, 'ok')
  assert.equal(calls.some(l => /plugin list/.test(l)), false)

  const broken = make()
  const skillDir = join(broken, KIT, 'plugins/kit/skills')
  const one = readdirSync(skillDir).find(n => existsSync(join(skillDir, n, 'SKILL.md')))!
  rmSync(join(skillDir, one, 'SKILL.md'))
  const kit = kitOf(dispatch(['install', '--agents', 'opencode'], broken, runner({}).runner))
  assert.equal(kit.confirmed, 'failed')
  assert.match(kit.confirmedReason, new RegExp(one))
})

test('C3-U9: codex canInstallCodexPlugin=false → failed + ручной fix, код 1', () => {
  const root = installProject({ '.codex/config.toml': 'plugins = { "kit@ai-dev-kit" = { enabled = true } }\n' })
  writeRegistry(join(root, KIT), [{ id: 'kit', kind: 'skill-plugin', source: './plugins/kit' }, ...rules()])
  const { runner: r } = runner({ codex: { stdout: '{"installed":[]}' } })
  const out = dispatch(['install', '--agents', 'codex'], root, r)
  assert.equal(out.code, 1)
  const kit = kitOf(out)
  assert.equal(kit.confirmed, 'failed')
  assert.match(kit.fix, /codex plugin add kit@ai-dev-kit/)
})

for (const [label, resp] of [['код 1', { code: 1, stdout: '' }], ['мусор', { stdout: 'not json' }]] as const) {
  test(`C3-U4: list ${label} → unchecked, код 0`, () => {
    const root = claudeKit()
    const { runner: r } = runner({ claude: resp })
    const out = dispatch(['install', '--agents', 'claude'], root, r)
    assert.equal(out.code, 0)
    const kit = kitOf(out)
    assert.equal(kit.confirmed, 'unchecked')
    assert.match(kit.confirmedReason, /plugin list/)
  })
}

test('C3-U7: exec у kit, marketplace в issues, отказ pr-flow → его exec failed', () => {
  const root = installProject()
  writeRegistry(join(root, KIT), [
    { id: 'kit', kind: 'skill-plugin', source: './plugins/kit' },
    { id: 'pr-flow', kind: 'mod', source: './mods/pr-flow' },
    ...rules(),
  ])
  // marketplace add даёт код 1 → warned (ownerless → issues[]); install pr-flow → код 1 → failed (own step).
  const runnerU7: Runner = { has: () => true, run: (c, a) => {
    if (c === 'claude' && a[0] === 'plugin' && a[1] === 'marketplace' && a[2] === 'add') return { code: 1, stdout: '', stderr: 'could not add' }
    if (c === 'claude' && a[0] === 'plugin' && a[1] === 'install' && a[2]?.startsWith('pr-flow@')) return { code: 1, stdout: '', stderr: '' }
    if (c === 'claude' && a[1] === 'list') return { code: 0, stdout: '[{"id":"kit@ai-dev-kit","scope":"user"}]', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  } }
  const env = JSON.parse(dispatch(['install', '--agents', 'claude'], root, runnerU7).stdout)
  const kit = env.components.find((c: { id: string }) => c.id === 'kit')
  assert.deepEqual(kit.exec, ['ok'])
  assert.equal(kit.confirmed, 'ok')
  const pr = env.components.find((c: { id: string }) => c.id === 'pr-flow')
  assert.deepEqual(pr.exec, ['failed'])
  assert.match(pr.fix, /install pr-flow --agents claude/)
  assert.ok(env.issues.some((i: { command: string; status: string }) => /marketplace add/.test(i.command) && i.status === 'warned'))
  assert.equal(env.summary.failed >= 1, true) // отказ протёк через confirmed (pr-flow не в списке)
})

test('C3-U8: bootstrap defaults упал → issues failed + fix argv, код 1, хуки исполнены', () => {
  const root = claudeKit()
  const calls: string[] = []
  const r: Runner = { has: () => true, run: (c, a) => {
    calls.push([c, ...a].join(' '))
    if ((a[0] ?? '').endsWith('defaults/install-dev-conventions.sh')) return { code: 1, stdout: '', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  } }
  const out = dispatch(['install', '--bootstrap', '--agents', 'claude'], root, r)
  assert.equal(out.code, 1)
  const env = JSON.parse(out.stdout)
  const def = env.issues.find((i: { command: string }) => /defaults\/install-dev-conventions\.sh/.test(i.command))
  assert.equal(def.status, 'failed')
  assert.equal(def.fix, def.command)
  assert.ok(calls.some(l => /rules\/hooks\/install-kit-sync\.sh/.test(l))) // хуки до/после исполнены
})

test('C3-U5: KIT_INSTALL_FAIL_APPLY → unchecked без вызова list, код 1', () => {
  process.env.KIT_INSTALL_FAIL_APPLY = '1'
  try {
    const root = claudeKit()
    const { runner: r, calls } = runner({ claude: { stdout: '[{"id":"kit@ai-dev-kit","scope":"user"}]' } })
    const out = dispatch(['install', '--agents', 'claude'], root, r)
    assert.equal(out.code, 1)
    const env = JSON.parse(out.stdout)
    assert.ok(env.components.every((c: { confirmed?: string }) => c.confirmed === 'unchecked'))
    assert.match(env.components[0].confirmedReason, /exec не запускался/)
    assert.equal(calls.some(l => /plugin list/.test(l)), false)
  } finally { delete process.env.KIT_INSTALL_FAIL_APPLY }
})

test('C3-U10: restartAgents claude при ok-установке, пусто без CLI', () => {
  const withCli = dispatch(['install', '--agents', 'claude'], claudeKit(), runner({ claude: { stdout: '[{"id":"kit@ai-dev-kit","scope":"user"}]' } }).runner)
  assert.deepEqual(JSON.parse(withCli.stdout).restartAgents, ['claude'])
  const text = dispatch(['install', '--agents', 'claude', '--text'], claudeKit(), runner({ claude: { stdout: '[{"id":"kit@ai-dev-kit","scope":"user"}]' } }).runner)
  assert.match(text.stdout, /Перезапустите: claude/)

  const noCli: Runner = { has: () => false, run: () => ({ code: 0, stdout: '', stderr: '' }) }
  assert.deepEqual(JSON.parse(dispatch(['install', '--agents', 'claude'], claudeKit(), noCli).stdout).restartAgents, [])
})

test('C3-U12: needs-input и blocked — без вызова list и без confirmed-полей', () => {
  const needs = installProject() // без агентов → needs-input
  const { runner: r, calls } = runner({})
  const out = dispatch(['install'], needs, r)
  assert.equal(out.code, 2)
  assert.equal(calls.some(l => /plugin list/.test(l)), false)
  const env = JSON.parse(out.stdout)
  assert.equal(env.result, 'needs-input')
  assert.equal(env.components.length, 0)
  assert.equal(env.summary, undefined)

  const blockedRoot = claudeKit()
  writeFileSync(join(blockedRoot, KIT, 'registry/components.json'), '{битый')
  const { runner: r2, calls: calls2 } = runner({})
  const out2 = dispatch(['install', '--agents', 'claude'], blockedRoot, r2)
  assert.equal(out2.code, 2)
  assert.equal(calls2.some(l => /plugin list/.test(l)), false)
  const env2 = JSON.parse(out2.stdout)
  assert.equal(env2.result, 'blocked')
  assert.equal(env2.summary, undefined)
})

test('C3-U11: dry-run — «запланировано», нет confirmed/unchecked-групп', () => {
  const root = claudeKit()
  const out = dispatch(['install', '--dry-run', '--agents', 'claude', '--text'], root, runner({}).runner)
  assert.match(out.stdout, /запланировано: \d+/)
  assert.doesNotMatch(out.stdout, /подтверждено|unchecked/)
  const env = JSON.parse(dispatch(['install', '--dry-run', '--agents', 'claude'], root, runner({}).runner).stdout)
  assert.ok(env.components.every((c: { confirmed?: string }) => c.confirmed === undefined))
  assert.equal(env.summary?.unchecked, undefined)
})

test('C3-U13: install confirmed failed ≡ doctor installedListing на том же состоянии', () => {
  const root = claudeKit() // settings с kit@ai-dev-kit (пишет applyArtifacts), plugin list пуст
  const env = JSON.parse(dispatch(['install', '--agents', 'claude'], root, runner({ claude: { stdout: '[]' } }).runner).stdout)
  assert.equal(env.components.find((c: { id: string }) => c.id === 'kit').confirmed, 'failed')

  // общий разбор: installedListing на том же состоянии даёт пустое множество — тот же источник решения
  const listing = installedListing('claude', root, runner({ claude: { stdout: '[]' } }).runner)
  assert.deepEqual('installed' in listing ? [...listing.installed] : listing, [])
  // кросс-проверка того же состояния doctor-отчётом: installed:kit@ai-dev-kit = error
  const doc = JSON.parse(dispatch(['doctor', '--agents', 'claude'], root, runner({ claude: { stdout: '[]' } }, root).runner).stdout)
  assert.equal(doc.checks.find((c: { id: string }) => c.id === 'claude:confirmed:installed:kit@ai-dev-kit').status, 'error')
  // побайтовый вывод doctor держится тестами doctor-report/doctor-confirmed (запускаются в final pass)
})
