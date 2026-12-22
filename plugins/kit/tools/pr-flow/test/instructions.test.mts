import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { CODEX_PARAMS, buildInstructions, claudeParams, openCodeParams } from '../src/instructions.ts'

const all = [claudeParams('/p'), CODEX_PARAMS, openCodeParams('/k')].map(buildInstructions)

describe('инструкции pr-flow', () => {
  test('U8 коммит без подтверждения сообщения', () => {
    for (const text of all) {
      assert.match(text, /сразу выполни `git commit`/)
      assert.match(text, /не спрашивай и не жди ответа/)
      assert.match(text, /сообщение коммита/)
      assert.doesNotMatch(text, /подтверждени[ея] (сообщения|коммита)|запрос разрешения/)
    }
  })

  test('U12 изменения docs/<slug>/ входят в коммит задачи', () => {
    for (const text of all) assert.match(text, /изменения в `docs\/<slug>\/`[^\n]*без отдельной просьбы/)
  })

  test('U9 имя ветки подтверждает пользователь', () => {
    for (const text of all) {
      assert.match(text, /trunk[^\n]*дождись подтверждения/)
      assert.match(text, /номером задачи[^\n]*hotfix[^\n]*дождись подтверждения/)
    }
  })

  test('U10 параметры подставлены, путь с пробелом в кавычках', () => {
    const text = buildInstructions({ ...openCodeParams('/tmp/my kit'), writeTool: 'инструментом Foo' })
    assert.ok(text.includes('node "/tmp/my kit/mods/pr-flow-opencode/forgejo.mts" pr find'))
    assert.ok(text.includes('инструментом Foo'))
    assert.doesNotMatch(text, /undefined|\$\{/)
  })

  test('U11 проверка перед push только у Codex', () => {
    const [claude, codex, opencode] = all
    assert.match(codex, /validate\.sh/)
    for (const text of [claude, opencode]) assert.doesNotMatch(text, /validate\.sh/)
  })

  test('U4: шаблон навыка Codex содержит запуск проверки и остановку при отказе', () => {
    const codex = buildInstructions(CODEX_PARAMS)
    assert.match(codex, /hooks\/validate\.sh/)
    assert.match(codex, /При ненулевом статусе покажи диагностику и остановись/)
    assert.match(codex, /Этот шаг нужен и при включённых хуках/)
    assert.match(codex, /<каталог-навыка>\/\.\.\/\.\.\/hooks\/forgejo\.mts/)
  })
})
