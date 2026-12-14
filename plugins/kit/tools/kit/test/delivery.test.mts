import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { checkDelivery, claudeInstance } from '../src/delivery.mts'
import { ROOT } from './sandbox.mts'

const put = (dir: string, path: string, text = 'x') => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text) }
const realKit = () => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-delivery-'))
  cpSync(join(ROOT, 'plugins/kit'), dir, { recursive: true, filter: s => !s.includes('node_modules') })
  return dir
}
const missing = (agent: 'claude' | 'codex', dir: string) => checkDelivery(agent, { dir }).missing

describe('комплектность kit', () => {
  test('U14: настоящая копия комплектна, потеря узла замыкания, обёртки или декларации даёт недостающее', () => {
    for (const agent of ['claude', 'codex'] as const) assert.deepEqual(checkDelivery(agent, { dir: realKit() }), { state: 'complete', complete: true, missing: [] })
    const core = realKit(); rmSync(join(core, 'tools/pr-flow/src/severity.ts'))     // звено цепочки импортов, не названное в списке файлов
    assert.deepEqual(missing('claude', core), ['tools/pr-flow/src/severity.ts'])
    const wrapper = realKit(); rmSync(join(wrapper, 'hooks/forgejo.mts'))            // обёртка CLI, на которую указывают инструкции Claude Code
    assert.ok(missing('claude', wrapper).includes('hooks/forgejo.mts'))
    const skill = realKit(); rmSync(join(skill, 'skills/pr-flow/SKILL.md'))
    assert.deepEqual(missing('codex', skill), ['skills/pr-flow/SKILL.md'])
    const dirInstead = realKit(); rmSync(join(dirInstead, 'hooks/codex.mts')); mkdirSync(join(dirInstead, 'hooks/codex.mts'))
    assert.ok(missing('codex', dirInstead).includes('hooks/codex.mts'))
    const outside = realKit(); put(outside, 'hooks/register.ts', "import '../../outside.ts'\n")
    assert.ok(missing('claude', outside).some(item => item.includes('../../outside.ts') && item.includes('за пределы плагина')))
    const emptyCommands = realKit(); put(emptyCommands, 'hooks/codex-hooks.json', '{"hooks":{"UserPromptSubmit":[{}],"PreToolUse":[{}]}}')
    assert.ok(missing('codex', emptyCommands).includes('hooks/codex-hooks.json: нет команд хуков'))
    const echo = realKit(); put(echo, 'hooks/codex-hooks.json', '{"hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"echo hooks/codex.mts"}]}],"PreToolUse":[{"matcher":"^Bash$","hooks":[{"type":"command","command":"echo hooks/codex.mts"}]}]}}')
    assert.ok(missing('codex', echo).includes('hooks/codex-hooks.json: нет команд хуков'))      // команда лишь упоминает файл
    const noModule = realKit(); put(noModule, 'hooks/hooks.json', '{"modules":[]}')
    assert.ok(missing('claude', noModule).includes('hooks/hooks.json: модуль ./register.ts'))
  })

  test('U15: выбор экземпляра привязан к проекту; неоднозначность и чужая копия не выбираются', () => {
    const root = mkdtempSync(join(tmpdir(), 'kit-project-'))
    const full = realKit(), old = mkdtempSync(join(tmpdir(), 'kit-old-'))
    put(old, '.claude-plugin/plugin.json', '{"name":"kit"}')
    const listing = [
      { id: 'kit@ai-dev-kit', scope: 'project', projectPath: '/somewhere/else', installPath: full },
      { id: 'kit@ai-dev-kit', scope: 'project', projectPath: root, installPath: old },
    ]
    assert.deepEqual(claudeInstance(listing, root), { dir: old })                       // комплектная копия чужого проекта не выбирается
    assert.equal(checkDelivery('claude', claudeInstance(listing, root)).complete, false)
    assert.deepEqual(claudeInstance([listing[0]], root), { absent: true })              // листинг получен, kit проекта в нём нет
    assert.ok('unknown' in claudeInstance('мусор', root))                               // формат неожиданный: «не определён», не «нет kit»
    assert.ok('unknown' in claudeInstance([{ id: 'kit@ai-dev-kit', scope: 'user', installPath: full }, { id: 'kit@ai-dev-kit', scope: 'user', installPath: old }], root))
    assert.equal(checkDelivery('claude', { unknown: 'причина' }).state, 'unknown')
    assert.equal(checkDelivery('claude', { absent: true }).state, 'absent')
  })

  test('U16: пустая, устаревшая или частичная поставка Claude Code', () => {
    assert.equal(checkDelivery('claude', { dir: join(tmpdir(), 'нет-такого-каталога') }).complete, false)   // пустой кеш
    const noPrFlow = mkdtempSync(join(tmpdir(), 'kit-old-')); put(noPrFlow, '.claude-plugin/plugin.json', '{"name":"kit"}')
    assert.equal(checkDelivery('claude', { dir: noPrFlow }).state, 'incomplete')                            // старый kit без PR-flow
    const hooksOnly = mkdtempSync(join(tmpdir(), 'kit-hooks-')); put(hooksOnly, 'hooks/hooks.json', '{"modules":["./register.ts"]}'); put(hooksOnly, 'hooks/register.ts', "import '../tools/pr-flow/src/check.ts'")
    const partial = missing('claude', hooksOnly)                                                            // файлы хуков есть, ядра и манифеста нет
    assert.ok(partial.includes('.claude-plugin/plugin.json') && partial.includes('tools/pr-flow/src/check.ts'))
  })
})
