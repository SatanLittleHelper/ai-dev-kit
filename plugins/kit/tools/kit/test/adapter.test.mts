import assert from 'node:assert/strict'
import { test } from 'node:test'
import { projectArtifacts, type Adapter } from '../src/adapter.mts'

// Тестовые потребители: каждый сам решает формат и пути своих артефактов.
const claudeFixture: Adapter = {
  id: 'claude',
  project(entries, existing) {
    return entries.flatMap(({ id }) => {
      if (id === 'block') {
        return [{ path: 'agents.md', content: existing['agents.md'].replace(
          /<!-- kit -->[\s\S]*?<!-- \/kit -->/,
          '<!-- kit -->\nnew\n<!-- /kit -->',
        ) }]
      }
      if (id === 'settings') {
        const settings = JSON.parse(existing['settings.json'])
        return [{ path: 'settings.json', content: JSON.stringify({ ...settings, kit: true }) }]
      }
      return [{ path: 'claude.json', content: JSON.stringify({ name: id }) }]
    })
  },
}
const codexFixture: Adapter = {
  id: 'codex',
  project: entries => entries.map(({ id }) => ({ path: 'codex.txt', content: 'codex:' + id })),
}

test('U1 один нейтральный вход даёт два разных формата, запись не изменяется', () => {
  const entry = Object.freeze({ id: 'example', kind: 'skill' })
  assert.deepEqual(projectArtifacts(claudeFixture, [entry], {}), [
    { path: 'claude.json', content: '{"name":"example"}' },
  ])
  assert.deepEqual(projectArtifacts(codexFixture, [entry], {}), [
    { path: 'codex.txt', content: 'codex:example' },
  ])
  // заморозка входа: адаптер не имеет права его мутировать
  assert.deepEqual(entry, { id: 'example', kind: 'skill' })
})

test('U4 исключение из доставки только для указанного потребителя', () => {
  const entry = Object.freeze({ id: 'example', kind: 'skill' })
  const excluded = { ...entry, delivery: { claude: false } }
  assert.deepEqual(projectArtifacts(claudeFixture, [excluded], {}), [])
  assert.equal(projectArtifacts(codexFixture, [excluded], {}).length, 1)
})

test('U2 обновление управляемого блока сохраняет текст вокруг него', () => {
  assert.deepEqual(projectArtifacts(claudeFixture, [{ id: 'block', kind: 'rule' }], {
    'agents.md': 'before\n<!-- kit -->\nold\n<!-- /kit -->\nafter\n',
  }), [{ path: 'agents.md', content: 'before\n<!-- kit -->\nnew\n<!-- /kit -->\nafter\n' }])
})

test('U3 слияние конфига сохраняет пользовательский ключ', () => {
  assert.deepEqual(projectArtifacts(claudeFixture, [{ id: 'settings', kind: 'mod' }], {
    'settings.json': '{"user":"keep","kit":false}',
  }), [{ path: 'settings.json', content: '{"user":"keep","kit":true}' }])
})
