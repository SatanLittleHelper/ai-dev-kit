import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { trustChecks } from '../src/doctor/pr-flow.mts'
import { ROOT } from './sandbox.mts'
import { doctorRun, editJson, project } from './doctor-support.mts'

const kitCopy = (drop?: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'doctor-kit-'))
  cpSync(join(ROOT, 'plugins/kit'), dir, { recursive: true, filter: s => !s.includes('node_modules') })
  if (drop) rmSync(join(dir, drop), { force: true })
  return dir
}
const row = (r: ReturnType<typeof doctorRun>, id: string) => r.find(id)

describe('doctor: PR-flow', () => {
  test('U13: доверие к хукам по событиям; «одобрено» только для подтверждённого, без источника — «не проверено»', () => {
    assert.deepEqual(trustChecks({ UserPromptSubmit: 'approved', PreToolUse: 'approved' }).map(c => c.status), ['ok', 'ok'])
    const one = trustChecks({ UserPromptSubmit: 'approved', PreToolUse: 'unknown' })
    assert.equal(one.find(c => c.id.endsWith('UserPromptSubmit'))!.status, 'ok')
    assert.match(one.find(c => c.id.endsWith('PreToolUse'))!.message, /доверие к хукам не проверено, проверьте хуки через \/hooks \(PreToolUse\)/)
    for (const c of [...one, ...trustChecks({})]) assert.doesNotMatch(c.message, /не работает/)
  })

  test('U21: doctor различает отсутствие, неполноту, комплектность и остаток ключа в Claude Code (реальные конфиги, листинги и каталоги)', () => {
    const root = project()
    const absent = doctorRun(root, { claude: [{ id: 'superpowers@superpowers-marketplace', scope: 'user' }] })
    assert.equal(row(absent, 'claude:confirmed:pr-flow-delivery').status, 'error')
    assert.match(row(absent, 'claude:confirmed:pr-flow-delivery').message, /kit не установлен/)
    const incomplete = doctorRun(root, { kitDir: kitCopy('hooks/register.ts') })
    assert.match(row(incomplete, 'claude:confirmed:pr-flow-delivery').message, /поставка неполна.*hooks\/register\.ts/)
    const complete = doctorRun(root, { kitDir: kitCopy() })
    assert.equal(row(complete, 'claude:confirmed:pr-flow-delivery').status, 'unchecked')
    assert.match(row(complete, 'claude:confirmed:pr-flow-delivery').message, /загрузка в сессии не подтверждена.*новой сессии/)
    assert.doesNotMatch(row(complete, 'claude:confirmed:pr-flow-delivery').message, /сработал/)
    editJson(root, '.claude/settings.json', d => { d.enabledPlugins['pr-flow@ai-dev-kit'] = false })   // остаток после частичной миграции, в том числе false
    const leftover = row(doctorRun(root, { kitDir: kitCopy() }), 'claude:confirmed:pr-flow-delivery')
    assert.match(leftover.message, /остался старый ключ pr-flow@ai-dev-kit/)
    assert.equal(leftover.fix, 'node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts update')   // готовая команда без --agents: сохранённый список каналов проекта не подменяется
  })

  test('U21: doctor сообщает, что экземпляр kit в Codex не подтверждён', () => {
    const codex = doctorRun(project())
    const delivery = row(codex, 'codex:confirmed:pr-flow-delivery')
    assert.equal(delivery.status, 'unchecked')
    assert.match(delivery.message, /не удалось определить экземпляр kit/)
  })

  test('U21: doctor проверяет комплектность подтверждённого экземпляра Codex', {
    todo: 'Открыто: experiment.md не подтверждает связь экземпляра с кешем Codex',
  })

  test('U22: устаревшая локальная копия — ошибка с действием; невозможность определить экземпляр не называется отсутствием kit', () => {
    const root = project()
    const old = row(doctorRun(root, { kitDir: kitCopy('hooks/register.ts') }), 'claude:confirmed:pr-flow-delivery')
    assert.equal(old.status, 'error')
    assert.match(old.fix ?? '', /install-mods\.sh kit/)
    const failed = row(doctorRun(root, { on: line => line.startsWith('claude plugin list') ? { code: 1, stderr: 'сбой' } : undefined }), 'claude:confirmed:pr-flow-delivery')
    assert.equal(failed.status, 'unchecked')
    assert.match(failed.message, /не удалось определить экземпляр kit/)
    const ambiguous = row(doctorRun(root, { claude: [{ id: 'kit@ai-dev-kit', scope: 'user', installPath: kitCopy() }, { id: 'kit@ai-dev-kit', scope: 'user', installPath: kitCopy() }] }), 'claude:confirmed:pr-flow-delivery')
    assert.equal(ambiguous.status, 'unchecked')
    assert.doesNotMatch(ambiguous.message, /не установлен/)
  })
})
