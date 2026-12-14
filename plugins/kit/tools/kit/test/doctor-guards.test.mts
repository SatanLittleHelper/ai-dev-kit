import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { doctorRun, editJson, editText, project, write } from './doctor-support.mts'

const KIT = '.claude/ai-dev-kit'
const GUARD = `./${KIT}/mods/flow-guard-opencode`

describe('doctor: неработающие защиты', () => {
  test('U11: doctor при отключённом kit называет выключенные защиты PR-flow', () => {
    const root = project()
    editJson(root, '.claude/settings.json', d => { d.enabledPlugins['kit@ai-dev-kit'] = false })
    editText(root, '.codex/config.toml', '[plugins."kit@ai-dev-kit"]\nenabled = true', '[plugins."kit@ai-dev-kit"]\nenabled = false')
    const r = doctorRun(root)
    for (const agent of ['claude', 'codex']) {
      const row = r.find(`${agent}:written:guard:commit-message`)
      assert.equal(row.status, 'warning')
      assert.match(row.message, /новые защиты PR-flow выключены, включите kit; работа прежних защит зависит от доступной копии старого плагина и состояния агента/)
      assert.match(row.fix, /kit@ai-dev-kit/)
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
