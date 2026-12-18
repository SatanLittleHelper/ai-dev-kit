import assert from 'node:assert/strict'
import { test } from 'node:test'
import { projectArtifacts } from '../src/adapter.mts'
import { createCodexAdapter } from '../src/adapters/codex.mts'
import { CODEX_FILES as FILES, entries, expected, installCodex, kitFiles, makeProject, snapshot } from './adapter-support.mts'

const adapter = createCodexAdapter({ stackPlugins: ['nestjs-best-practices'] })
const START = '<!-- ai-dev-kit:rules:start (auto-generated, do not edit — regenerate via .claude/ai-dev-kit/rules/build-agents-md.sh) -->'
const END = '<!-- ai-dev-kit:rules:end -->'

function assertParity(seed: Record<string, string>): Record<string, string> {
  const root = makeProject(seed)
  const before = snapshot(root, FILES)
  const want = expected(before, projectArtifacts(adapter, entries(), { ...kitFiles(), ...before }))
  installCodex(root, 'nestjs-best-practices')
  const actual = snapshot(root, FILES)
  assert.deepEqual(want, actual)
  return actual
}

test('I3 пустой проект: адаптер повторяет установщики Codex', () => {
  const files = assertParity({})
  assert.match(files['.codex/config.toml'], /\[plugins\."kit@ai-dev-kit"\]/)
  assert.doesNotMatch(files['.codex/config.toml'], /pr-flow@ai-dev-kit/)
})

test('I4 отключённый плагин, чужой хук и текст вокруг блока сохраняются', () => {
  const files = assertParity({
    '.codex/config.toml': 'model = "x"\n\n[plugins."kit@ai-dev-kit"]\nenabled = false\n',
    '.codex/hooks.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }),
    'AGENTS.md': `до\n${START}\nстарое\n${END}\nпосле\n`,
  })
  assert.match(files['.codex/config.toml'], /enabled = false/)
  assert.ok(files['AGENTS.md'].startsWith('до\n'))
  assert.ok(files['AGENTS.md'].endsWith(`${END}\nпосле\n`))
})

test('I5 AGENTS.md без блока: блок дописывается в конец', () => {
  const files = assertParity({ 'AGENTS.md': 'мои правила\n' })
  assert.ok(files['AGENTS.md'].startsWith(`мои правила\n\n${START}\n`))
})

test('правило Raw SQL переносится буквально при создании и замене блока', () => {
  const source = kitFiles()['.claude/ai-dev-kit/rules/base/workflow-and-misc.md']
  const line = source.split('\n').find(value => value.includes('**Raw SQL'))
  assert.ok(line)
  assert.ok(line.includes('`*.constants.ts`'))
  assert.ok(line.includes(' ('))
  for (const seed of [{}, { 'AGENTS.md': `${START}\nстарое\n${END}\n` }]) {
    assert.ok(assertParity(seed)['AGENTS.md'].split('\n').includes(line))
  }
})

test('U2 артефакт возвращается только для устаревшего файла', () => {
  const ready = expected(kitFiles(), projectArtifacts(adapter, entries(), kitFiles()))
  assert.ok(ready['.codex/hooks.json'], 'адаптер создаёт файл хуков Codex')
  const hooks = JSON.parse(ready['.codex/hooks.json'])
  delete hooks.hooks.Stop
  const artifacts = projectArtifacts(adapter, entries(), { ...ready, '.codex/hooks.json': JSON.stringify(hooks) })
  assert.deepEqual(artifacts.map(a => a.path), ['.codex/hooks.json'])
})

test('U7 битый hooks.json даёт ошибку с путём и ни одного артефакта', () => {
  assert.throws(
    () => projectArtifacts(adapter, entries(), { ...kitFiles(), '.codex/hooks.json': '{' }),
    /\.codex\/hooks\.json/,
  )
})
