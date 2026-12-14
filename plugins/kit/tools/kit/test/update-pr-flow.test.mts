import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ROOT } from './sandbox.mts'
import { chosen, project, read, update } from './update-support.mts'

const OLD = 'pr-flow@ai-dev-kit', KIT = 'kit@ai-dev-kit'

function kitCopy(drop?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'kit-copy-'))
  cpSync(join(ROOT, 'plugins/kit'), dir, { recursive: true, filter: s => !s.includes('node_modules') })
  if (drop) rmSync(join(dir, drop), { force: true })
  return dir
}
const settings = (enabledPlugins: Record<string, boolean>) => ({ '.claude/settings.json': JSON.stringify({ enabledPlugins }) })
const enabled = (root: string) => JSON.parse(read(root, '.claude/settings.json')).enabledPlugins
const listing = (root: string, installPath: () => string, projectPath = () => root) => (line: string) =>
  line.startsWith('claude plugin list --json')
    ? { stdout: JSON.stringify([{ id: KIT, scope: 'project', projectPath: projectPath(), installPath: installPath() }]) } : undefined
const withKitWrittenByInstaller = (root: string, inner: (line: string) => ReturnType<ReturnType<typeof listing>>) => (line: string) => {
  if (line.startsWith('bash') && line.includes('install-mods.sh')) {
    const doc = JSON.parse(read(root, '.claude/settings.json')); doc.enabledPlugins[KIT] = true
    writeFileSync(join(root, '.claude/settings.json'), JSON.stringify(doc))
  }
  return inner(line)
}

describe('шаг pr-flow-keys', () => {
  test('I10: неполная поставка (в том числе без обёртки Forgejo) → исправление → повтор → без изменений; чужая комплектная копия не помогает', () => {
    for (const drop of ['hooks/register.ts', 'hooks/forgejo.mts']) {
      let path = kitCopy(drop)
      const root = project({ ...chosen('claude'), ...settings({ [OLD]: true, [KIT]: true, 'other@ai-dev-kit': false }) })
      const on = listing(root, () => path)
      const first = update(root, [], { on })
      assert.equal(first.step('pr-flow-keys').status, 'failed')
      assert.match(first.step('pr-flow-keys').warnings.join('\n'), new RegExp(drop.replace('.', '\\.')))
      assert.equal(enabled(root)[OLD], true)                                         // старый ключ сохранён
      assert.equal(first.report().result, 'failed')                                  // неполная миграция не объявляется успехом
      path = kitCopy()
      assert.equal(update(root, [], { on }).step('pr-flow-keys').status, 'ok')
      assert.equal(OLD in enabled(root), false)                                      // ключ удалён
      assert.equal(enabled(root)['other@ai-dev-kit'], false)
      const before = read(root, '.claude/settings.json')
      update(root, [], { on })
      assert.equal(read(root, '.claude/settings.json'), before)                      // повтор ничего не меняет
    }
    const other = project({ ...chosen('claude'), ...settings({ [OLD]: true, [KIT]: true }) })
    const wrong = update(other, [], { on: listing(other, () => kitCopy(), () => '/somewhere/else') })   // комплектная копия принадлежит другому проекту
    assert.equal(wrong.step('pr-flow-keys').status, 'failed')
    assert.equal(enabled(other)[OLD], true)
  })

  test('I10: Codex сохраняет старый ключ при неподтверждённом экземпляре kit', () => {
    const text = `[plugins."${OLD}"]\nenabled = false\n\n[plugins."${KIT}"]\nenabled = true\n`
    const root = project({ ...chosen('codex'), '.codex/config.toml': text })
    const result = update(root, [], {
      on: line => line.startsWith('codex plugin list') ? { stdout: '{"installed":[]}' } : undefined,
    })
    const step = result.step('pr-flow-keys')
    assert.equal(step.status, 'ok')   // экземпляр Codex не подтверждается (E7): предупреждение, а не отказ шага
    assert.equal(read(root, '.codex/config.toml'), text)
    const warnings = step.warnings.join('\n')
    assert.match(warnings, /экземпляр kit не определён/)
    assert.match(warnings, /pr-flow@ai-dev-kit/)
    assert.doesNotMatch(warnings, /сброшено|теперь действуют|PR-flow доставлен/)
  })

  test('I10: альтернативная запись kit=false сохраняет старый ключ и исключает kit из установки Codex', () => {
    const text = `plugins."${KIT}".enabled = false\n\n[plugins."${OLD}"]\nenabled = true\n`
    const root = project({ ...chosen('codex'), '.codex/config.toml': text })
    const result = update(root, [])
    assert.equal(result.scripts().some(line => /install-codex-plugins\.sh.*\bkit\b/.test(line)), false)
    assert.equal(result.step('pr-flow-keys').status, 'ok')
    assert.equal(read(root, '.codex/config.toml'), text)
  })

  test('I10: успешная миграция ключа Codex', {
    todo: 'Открыто: experiment.md не подтверждает связь экземпляра с кешем Codex',
  })

  test('I11: pr-flow=false сбрасывается; отчёт различает kit, включённый до обновления, и включённый установщиком', () => {
    // kit был включён до обновления
    const already = project({ ...chosen('claude'), ...settings({ [OLD]: false, [KIT]: true }) })
    const first = update(already, [], { on: listing(already, () => kitCopy()) })
    assert.equal(OLD in enabled(already), false)
    assert.match(first.step('pr-flow-keys').warnings.join('\n'), /отдельного выключателя PR-flow больше нет/)
    assert.doesNotMatch(first.step('pr-flow-keys').warnings.join('\n'), /ключа kit не было/)
    // kit включён установщиком при этом обновлении: защит до него не было
    const written = project({ ...chosen('claude'), ...settings({ [OLD]: false }) })
    const second = update(written, [], { on: withKitWrittenByInstaller(written, listing(written, () => kitCopy())) })
    assert.equal(enabled(written)[KIT], true)
    assert.equal(OLD in enabled(written), false)
    const text = second.step('pr-flow-keys').warnings.join('\n')
    assert.match(text, /отдельного выключателя PR-flow больше нет/)
    assert.match(text, /до этого обновления ключа kit не было: защиты kit не действовали, теперь действуют/)
    // регрессия: установщик kit не включил — ключ pr-flow остаётся, шаг провален
    const bare = project({ ...chosen('claude'), ...settings({ [OLD]: false }) })
    const kept = update(bare, [], { on: listing(bare, () => kitCopy()) })
    assert.equal(enabled(bare)[OLD], false)
    assert.equal(kept.step('pr-flow-keys').status, 'failed')
    const warnings = kept.step('pr-flow-keys').warnings.join('\n')
    assert.match(warnings, /kit не включён/)
    assert.doesNotMatch(warnings, /сброшено|теперь действуют|PR-flow доставлен/)
  })

  test('U18: невыбранный канал не меняется (только OpenCode и один выбранный канал)', () => {
    const files = { ...settings({ [OLD]: true, [KIT]: true }), '.codex/config.toml': `[plugins."${OLD}"]\nenabled = true\n` }
    const opencode = project({ ...chosen('opencode'), ...files })
    const before = [read(opencode, '.claude/settings.json'), read(opencode, '.codex/config.toml')]
    update(opencode, [])
    assert.deepEqual([read(opencode, '.claude/settings.json'), read(opencode, '.codex/config.toml')], before)
    const claudeOnly = project({ ...chosen('claude'), ...files })
    assert.equal(update(claudeOnly, [], { on: listing(claudeOnly, () => kitCopy()) }).step('pr-flow-keys').status, 'ok')
    assert.equal(OLD in enabled(claudeOnly), false)
    assert.match(read(claudeOnly, '.codex/config.toml'), /pr-flow@ai-dev-kit/)
    // нечитаемый конфиг невыбранного канала не мешает обновлению выбранного
    const broken = project({ ...chosen('opencode'), '.codex/config.toml': '[plugins\nнекорректно' })
    assert.equal(update(broken, []).report().result, 'ok')
    const brokenCodex = project({ ...chosen('claude'), ...settings({ [KIT]: true }), '.codex/config.toml': '[plugins\nнекорректно' })
    assert.equal(update(brokenCodex, [], { on: listing(brokenCodex, () => kitCopy()) }).report().result, 'ok')
    // нечитаемый конфиг выбранного канала даёт штатный отчёт с проваленным шагом, а не исключение
    const selected = update(project({ ...chosen('codex'), '.codex/config.toml': '[plugins\nнекорректно' }), [])
    assert.equal(selected.report().result, 'failed')
  })
})
