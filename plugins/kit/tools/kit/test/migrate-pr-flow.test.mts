import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { planKeys, removeCodexPlugin } from '../src/migrate-pr-flow.mts'

const OLD = 'pr-flow@ai-dev-kit', KIT = 'kit@ai-dev-kit'
const full = { state: 'complete', complete: true, missing: [] } as const
const partial = { state: 'incomplete', complete: false, missing: ['skills/pr-flow/SKILL.md'] } as const

describe('миграция ключей PR-flow', () => {
  test('U17: правило ключей', () => {
    const regular = planKeys({ [OLD]: true, [KIT]: true }, full, null)
    assert.equal(regular.removeLegacy, true)
    assert.equal(regular.failed, false)
    const absent = planKeys({ [OLD]: true }, full, null)                         // kit после установки не включён: ключ сохраняется
    assert.equal(absent.removeLegacy, false)
    assert.equal(absent.failed, true)
    assert.match(absent.warnings.join('\n'), /kit не включён/)
    const off = planKeys({ [OLD]: true, [KIT]: false }, full, null)
    assert.equal(off.removeLegacy, false)                                        // выбор пользователя не отменяется
    assert.equal(off.failed, false)
    assert.match(off.notes.join('\n'), /новый kit выключен, старый ключ сохранён/)
    assert.match(off.notes.join('\n'), /зависит от доступной старой копии/)
  })

  test('U17: сообщение о прежнем отсутствии защит зависит от состояния kit до миграции', () => {
    const absentBefore = planKeys({ [OLD]: true, [KIT]: true }, full, null, { [OLD]: true })
    assert.match(absentBefore.notes.join('\n'), /до этого обновления ключа kit не было: защиты kit не действовали, теперь действуют/)
    const presentBefore = planKeys({ [OLD]: true, [KIT]: true }, full, null, { [OLD]: true, [KIT]: true })
    assert.doesNotMatch(presentBefore.notes.join('\n'), /ключа kit не было/)
  })

  test('U19: отчёт по моделям доверия и неполной поставке', () => {
    const unknown = planKeys({ [OLD]: true, [KIT]: true }, full, 'unknown').notes.join('\n')
    assert.match(unknown, /доверие к хукам не проверено, проверьте хуки через \/hooks/)
    assert.doesNotMatch(unknown, /одобрите|теперь действуют|защиты активны/)
    const unknownAfterInstall = planKeys({ [OLD]: false, [KIT]: true }, full, 'unknown', { [OLD]: false })
    assert.doesNotMatch(unknownAfterInstall.notes.join('\n'), /теперь действуют|защиты активны/)
    assert.equal(unknownAfterInstall.removeLegacy, true)
    const absent = planKeys({ [OLD]: true, [KIT]: true }, full, { unapproved: ['PreToolUse'] }).notes.join('\n')
    assert.match(absent, /одобрите хуки PreToolUse через \/hooks/)
    const claude = planKeys({ [OLD]: true, [KIT]: true }, full, null).notes.join('\n')
    assert.match(claude, /PR-flow доставлен/)
    assert.doesNotMatch(claude, /\/hooks/)
    for (const delivery of [partial, { state: 'unknown', complete: false, missing: ['экземпляр kit не определён: причина'] } as const, { state: 'absent', complete: false, missing: ['kit не установлен'] } as const]) {
      const plan = planKeys({ [OLD]: true, [KIT]: true }, delivery, 'unknown')
      assert.equal(plan.removeLegacy, false)
      assert.equal(plan.failed, true)
      assert.match(plan.warnings.join('\n'), new RegExp(delivery.missing[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      assert.match(plan.warnings.join('\n'), /повторите обновление/)
    }
  })

  test('U20: pr-flow=false сбрасывается, остальные false сохраняются, удаление не трогает постороннее', () => {
    const plan = planKeys({ [OLD]: false, [KIT]: true, 'quick-actions@ai-dev-kit': false }, full, null)
    assert.equal(plan.removeLegacy, true)
    assert.match(plan.notes.join('\n'), /отдельного выключателя PR-flow больше нет/)
    const text = '[plugins."pr-flow@ai-dev-kit"]\nenabled = false\n\n[plugins."quick-actions@ai-dev-kit"]\nenabled = false\n'
    assert.equal(removeCodexPlugin(text, OLD), '[plugins."quick-actions@ai-dev-kit"]\nenabled = false\n')
    // строка многострочного значения, совпадающая с заголовком: построчное удаление изменило бы посторонние данные
    const multiline = 'note = """\n[plugins."pr-flow@ai-dev-kit"]\n"""\n\n[plugins."pr-flow@ai-dev-kit"]\nenabled = true\n'
    assert.equal(removeCodexPlugin(multiline, OLD), undefined)
    // запись не в литеральной форме секции: удалить нельзя
    assert.equal(removeCodexPlugin("plugins.'pr-flow@ai-dev-kit'.enabled = false\n", OLD), undefined)
  })
})
