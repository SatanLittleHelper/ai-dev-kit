import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { doctorRun, editJson, editText, project, write } from './doctor-support.mts'

const KIT = '.claude/ai-dev-kit'
const GUARD = `./${KIT}/mods/flow-guard-opencode`

describe('doctor: неработающие защиты', () => {
  test('U24 выключенный pr-flow называет неактивную проверку коммита', () => {
    const root = project()
    editJson(root, '.claude/settings.json', d => { d.enabledPlugins['pr-flow@ai-dev-kit'] = false })
    editText(root, '.codex/config.toml', '[plugins."pr-flow@ai-dev-kit"]\nenabled = true', '[plugins."pr-flow@ai-dev-kit"]\nenabled = false')
    const r = doctorRun(root)
    for (const agent of ['claude', 'codex']) {
      const row = r.find(`${agent}:written:guard:commit-message`)
      assert.equal(row.status, 'warning')
      assert.match(row.message, /сообщения коммита не работает.*pr-flow/)
      assert.match(row.fix, /pr-flow@ai-dev-kit/)
    }
  })

  test('U25 неподключённый плагин защит виден с командой установки', () => {
    const root = project()
    assert.equal(doctorRun(root).code, 0)
    editJson(root, `${KIT}/registry/components.json`, d => {
      d.components.push({ id: 'flow-guard', kind: 'mod', source: './mods/flow-guard-opencode', delivery: { claude: false, codex: false } })
    })
    write(root, `${KIT}/mods/flow-guard-opencode/index.ts`, 'fixture\n')
    const row = doctorRun(root).find(`opencode:written:plugins:${GUARD}`)
    assert.equal(row.status, 'warning')
    assert.match(row.message, /защиты не работают/)
    assert.match(row.fix, /install-opencode\.sh/)
  })
})
