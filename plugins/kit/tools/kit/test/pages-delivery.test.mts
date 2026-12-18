import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkDelivery } from '../src/delivery.mts'
import { ROOT } from './sandbox.mts'

const CLI = 'tools/pages/cli/main.mts'
const kitCopy = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-pages-'))
  cpSync(join(ROOT, 'plugins/kit'), dir, { recursive: true, filter: source => !source.includes('node_modules') })
  return dir
}

test('U39: инструмент и скилл доходят до Claude Code, Codex и OpenCode', () => {
  const opencode = readFileSync(join(ROOT, 'opencode.jsonc'), 'utf8')
  const configured = /"\.\/plugins\/kit\/([^"]+)"/.exec(opencode)?.[1]
  assert.equal(configured, 'skills', 'OpenCode читает каталог навыков плагина kit')
  for (const agent of ['claude', 'codex', 'opencode'] as const) {
    const dir = kitCopy()
    if (agent !== 'opencode') assert.equal(checkDelivery(agent, { dir }).complete, true, agent)
    const skillDir = join(dir, agent === 'opencode' ? configured! : 'skills', 'reading-external-pages')
    assert.ok(existsSync(join(skillDir, 'SKILL.md')), `${agent}: скилл`)
    assert.ok(existsSync(join(skillDir, '..', '..', CLI)), `${agent}: инструмент от каталога скилла`)
    rmSync(join(dir, CLI))
    assert.equal(existsSync(join(skillDir, '..', '..', CLI)), false, `${agent}: без файла инструмент не находится`)
  }
})
