import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { run } from '../cli/run.mts'
import type { Io } from '../cli/run.mts'
import { initTestRepository, tempRoot } from './support.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'

const NOW = new Date(2026, 11, 17)
const REPO = new URL('../../../../../', import.meta.url)
const URL_PR = 'https://forgejo.example/org/repo/pulls/7'
const CONVERGED = { iter: 1, max: 3, verdict: 'NO_MAJOR_ISSUES', converged: true, blocking: 0, reportPath: '.doc-review/x/iter-1-report.md', atCap: false }
const KINDS = ['unit', 'screenshot', 'integration', 'e2e']
const TEXTS: Record<string, string> = {
  spec: '# Спека\n\n## Требования\n\n1. Поведение задачи описано на русском языке.\n',
  plan: ['> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.', '', '## Global Constraints', '', '- rules/base/minimal-change.md', '', '### Task 1: Реализация', '', '- [ ] Выполнить шаг', ''].join('\n'),
}
const configWith = (kinds: string[]) => JSON.stringify({ testing: { commands: Object.fromEntries(kinds.map(kind => [kind, `run ${kind}`])) } })
const card = (layer: string) => ['# Тест-план', '', '## R1 · Требование', '', `**${layer === 'e2e' ? 'E' : 'U'}1 · поведение**  [${layer}]`, '- Дано: вход', '- Когда: вызов', '- Тогда: результат', '- Ловит: поломку', ''].join('\n')

const session = (exitCode: (command: string) => number = () => 0) => {
  const root = tempRoot()
  initTestRepository(root)
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/task-flow-a1\n')
  seedRules(root)
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, '.claude', 'dev-conventions.json'), configWith(KINDS))
  const stub = stubRunners({ result: { decision: 'approved', message: 'ок' }, review: [CONVERGED, CONVERGED, CONVERGED] })
  const io: Io = {
    cwd: root, now: () => NOW, out: () => {}, runners: stub.runners, sleep: () => {},
    exec: command => ({ code: command.startsWith('command -v') ? 0 : exitCode(command) }), git: args => (args[0] === 'rev-parse' ? 'abc123' : ''),
    prLookup: () => ({ state: 'open', merged: false, headRef: 'task-flow-a1', fromFork: false, url: URL_PR }),
  }
  const flow = (...argv: string[]): { code: number; json: Record<string, any> } => {
    let output = ''
    const code = run(argv, { ...io, out: text => { output = text } })
    return { code, json: JSON.parse(output) }
  }
  const write = (rel: string, text: string) => {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
  const doc = (stage: string, text = TEXTS[stage]) => {
    const draft = flow('next', '--stage', stage).json.package.draftPath as string
    write(draft.slice(draft.indexOf('tmp/drafts')), text)
    assert.equal(flow('submit').json.result, 'pending')
    assert.equal(flow('wait').json.result, 'approved')
  }
  const agent = (stage: string) => {
    if (stage === 'implement') flow('next', '--stage', 'implement', '--method', 'inline')
    write(`tmp/flow/A1/${stage}.md`, `итог ${stage}`)
    assert.equal(flow('done', stage, '--evidence', `tmp/flow/A1/${stage}.md`).code, 0)
  }
  const fullRun = (id: string) => {
    flow('parallel', 'run', 'begin', '--id', id)
    for (const kind of flow('parallel', 'status').json.requiredKinds as string[]) flow('parallel', 'run', 'entry', '--kind', kind, '--command', `run ${kind}`)
    flow('parallel', 'run', 'finish')
  }
  const toBranches = () => {
    flow('start', 'A1', '--no-tracker')
    doc('spec')
    doc('plan')
  }
  const toMerge = () => {
    toBranches()
    flow('parallel', 'start', 'implement')
    doc('test-plan', card('unit'))
    assert.equal(flow('parallel', 'start', 'tests').code, 0)
    for (const stage of ['implement', 'tests']) {
      agent(stage)
      assert.equal(flow('parallel', 'result', stage, '--id', `${stage}-1`).code, 0)
    }
  }
  return { root, flow, write, doc, agent, fullRun, toBranches, toMerge }
}

test('U11: механизм доставляется всем трём агентам, ограничение завершения описано', () => {
  const components = JSON.parse(readFileSync(new URL('registry/components.json', REPO), 'utf8')).components as { id: string; delivery?: Record<string, unknown> }[]
  const adapters = JSON.parse(readFileSync(new URL('registry/adapters.json', REPO), 'utf8')) as { id: string; status: string }[]
  const kit = components.find(component => component.id === 'kit')
  assert.ok(kit)
  for (const agent of ['claude', 'codex', 'opencode']) {
    assert.equal(adapters.find(adapter => adapter.id === agent)?.status, 'ready')
    assert.notEqual(kit.delivery?.[agent], false)
  }
  const skill = readFileSync(new URL('plugins/kit/skills/task-flow/SKILL.md', REPO), 'utf8')
  assert.match(skill, /flow parallel/)
  assert.match(skill, /общий прогон/)
})

test('I3: недостающая инфраструктура блокирует подготовку тестовой ветки, а не заменяется слабым уровнем', () => {
  const { root, flow, toBranches, doc } = session()
  toBranches()
  doc('test-plan', card('e2e'))
  writeFileSync(join(root, '.claude', 'dev-conventions.json'), configWith(['unit']))

  const blocked = flow('parallel', 'start', 'tests')
  assert.notEqual(blocked.code, 0)
  assert.match(blocked.json.reason, /e2e/)
  writeFileSync(join(root, '.claude', 'dev-conventions.json'), configWith(KINDS))
  assert.equal(flow('parallel', 'start', 'tests').code, 0)
})

test('I11: после смены основания на повторное согласование идёт только затронутый план', () => {
  const { flow, write, toBranches, doc } = session()
  toBranches()
  flow('parallel', 'start', 'implement')
  doc('test-plan', card('unit'))
  const specPath = flow('status').json.stages.find((stage: { name: string }) => stage.name === 'spec').evidence as string
  write(specPath, 'спека изменена после согласования обоих планов, на русском языке')

  const response = flow('parallel', 'reapprove', 'test-plan', '--reason', 'спека изменена', '--what', 'план реализации проверен на соответствие новой спеке')
  assert.equal(response.code, 0)
  const status = flow('status').json
  assert.equal(status.stages.find((stage: { name: string }) => stage.name === 'test-plan').status, 'pending')
  assert.equal(status.stages.find((stage: { name: string }) => stage.name === 'plan').status, 'done')
  assert.deepEqual(flow('parallel', 'status').json.parallel.restored, [{ stage: 'plan', note: 'план реализации проверен на соответствие новой спеке' }])
  const synced = flow('sync')
  assert.equal(synced.code, 0, JSON.stringify(synced.json))
})

test('E1: после исправления повторяются затронутые проверки и итоговый прогон', () => {
  const state = { failUnit: true }
  const { flow, toMerge, write, fullRun } = session(command => (state.failUnit && command === 'run unit' ? 1 : 0))
  toMerge()
  fullRun('run-1')
  assert.equal(flow('parallel', 'run', 'verdict').json.success, false)
  write('tmp/flow/A1/merge.md', 'прогон')
  assert.notEqual(flow('done', 'merge', '--evidence', 'tmp/flow/A1/merge.md').code, 0)

  state.failUnit = false
  flow('parallel', 'fix', 'unit')
  assert.equal(flow('parallel', 'result', 'implement', '--id', 'implement-2').code, 0)
  assert.equal(flow('parallel', 'run', 'verdict').json.success, false)

  fullRun('run-2')
  assert.equal(flow('parallel', 'run', 'verdict').json.success, true)
  assert.equal(flow('done', 'merge', '--evidence', 'tmp/flow/A1/merge.md').code, 0)
})

for (const agent of ['claude', 'codex', 'opencode']) {
  test(`E2: параллельные стадии, согласование и восстановление работают для ${agent}`, () => {
    const { flow, write, toBranches, agent: closeAgent } = session()
    toBranches()
    assert.deepEqual(flow('status').json.active, ['implement', 'test-plan'])

    const draft = flow('next', '--agent', agent, '--stage', 'test-plan').json.package.draftPath as string
    write(draft.slice(draft.indexOf('tmp/drafts')), card('unit'))
    assert.equal(flow('validate').code, 0)
    flow('submit', '--agent', agent)
    assert.equal(flow('wait').json.result, 'approved')
    assert.deepEqual(flow('status').json.active, ['implement', 'tests'])

    flow('parallel', 'start', 'implement')
    flow('parallel', 'start', 'tests')
    for (const stage of ['implement', 'tests']) {
      closeAgent(stage)
      assert.equal(flow('parallel', 'result', stage, '--id', `${stage}-1`).code, 0)
    }
    const before = flow('parallel', 'status').json.parallel
    // Прерывание посреди объединения: прогон начат и не завершён. Между вызовами у CLI нет общей памяти, состояние читается с диска.
    flow('parallel', 'run', 'begin', '--id', 'half')
    const after = flow('status')
    assert.match(after.json.instruction, /не завершён/)
    const restored = flow('parallel', 'status').json.parallel
    assert.equal(restored.run.finished, false)
    assert.equal(flow('parallel', 'run', 'verdict').json.success, false)
    assert.equal(restored.baseRevision, before.baseRevision)
    assert.deepEqual(flow('status').json.active, ['merge'])
  })
}

test('E3: полный проход нового маршрута закрывается только после успешного общего прогона', () => {
  const { flow, toMerge, write, agent, fullRun } = session()
  toMerge()
  write('tmp/flow/A1/merge.md', 'прогон')
  assert.notEqual(flow('done', 'merge', '--evidence', 'tmp/flow/A1/merge.md').code, 0)

  fullRun('run-1')
  assert.equal(flow('parallel', 'run', 'verdict').json.success, true)
  assert.equal(flow('done', 'merge', '--evidence', 'tmp/flow/A1/merge.md').code, 0)
  for (const stage of ['simplify', 'check', 'local-test']) agent(stage)
  flow('submit')
  assert.equal(flow('wait').json.result, 'approved')
  assert.equal(flow('done', 'pr', '--evidence', URL_PR).json.completed, true)
})

test('требуемые виды: unit-only тест-план даёт requiredKinds [unit] и merge закрывается одной записью unit', () => {
  const { flow, toMerge, write, fullRun } = session()
  toMerge()

  assert.deepEqual(flow('parallel', 'status').json.requiredKinds, ['unit'])
  fullRun('run-1')
  assert.equal(flow('parallel', 'run', 'verdict').json.success, true)
  write('tmp/flow/A1/merge.md', 'прогон')
  assert.equal(flow('done', 'merge', '--evidence', 'tmp/flow/A1/merge.md').code, 0)
})

test('старт ветки tests: unit-only не требует команд других видов, скриншотная карточка требует screenshot', () => {
  const unitOnly = session()
  writeFileSync(join(unitOnly.root, '.claude', 'dev-conventions.json'), configWith(['unit']))
  unitOnly.toBranches()
  unitOnly.doc('test-plan', card('unit'))
  assert.equal(unitOnly.flow('parallel', 'start', 'tests').code, 0)

  const screenshot = session()
  screenshot.toBranches()
  const screenshotCard = card('e2e').replace('[e2e]', '[e2e, скриншот]')
  screenshot.doc('test-plan', screenshotCard)
  writeFileSync(join(screenshot.root, '.claude', 'dev-conventions.json'), configWith(['unit', 'e2e']))
  const blocked = screenshot.flow('parallel', 'start', 'tests')
  assert.notEqual(blocked.code, 0)
  assert.match(blocked.json.reason, /screenshot/)
})

test('run entry и parallel fix для невостребованного вида отклонены и не влияют на вердикт', () => {
  const { flow, toMerge } = session()
  toMerge()
  flow('parallel', 'run', 'begin', '--id', 'run-1')

  const entry = flow('parallel', 'run', 'entry', '--kind', 'e2e', '--command', 'run e2e')
  const fix = flow('parallel', 'fix', 'e2e')

  for (const response of [entry, fix]) {
    assert.notEqual(response.code, 0)
    assert.match(response.json.reason, /не требуется тест-планом/)
  }
  assert.equal(flow('parallel', 'run', 'entry', '--kind', 'unit', '--command', 'run unit').code, 0)
  flow('parallel', 'run', 'finish')
  assert.equal(flow('parallel', 'run', 'verdict').json.success, true)
})

test('fix требуемого вида: повторная запись гасит повтор и вердикт успешен', () => {
  const state = { unitFails: true }
  const { flow, toMerge, fullRun } = session(command => (state.unitFails && command === 'run unit' ? 1 : 0))
  toMerge()
  fullRun('run-1')
  assert.equal(flow('parallel', 'run', 'verdict').json.success, false)

  state.unitFails = false
  assert.equal(flow('parallel', 'fix', 'unit').code, 0)
  assert.equal(flow('parallel', 'result', 'implement', '--id', 'implement-2').code, 0)
  fullRun('run-2')
  assert.equal(flow('parallel', 'run', 'verdict').json.success, true)
})

test('parallel accept удалён: подкоманда неизвестна, а поле testNotApplicable в состоянии игнорируется', () => {
  const { root, flow, toMerge, write, fullRun } = session()
  toMerge()
  const path = join(root, 'tmp', 'flow', 'A1.json')
  const state = JSON.parse(readFileSync(path, 'utf8'))
  state.parallel.testNotApplicable = { reason: 'нет границ', testPlanHash: 'T1' }
  writeFileSync(path, JSON.stringify(state))

  const accept = flow('parallel', 'accept', '--reason', 'нет границ')
  fullRun('run-1')

  assert.notEqual(accept.code, 0)
  assert.match(accept.json.reason, /Подкоманды parallel/)
  assert.doesNotMatch(accept.json.reason, /accept/)
  assert.equal(flow('parallel', 'run', 'verdict').json.success, true)
  write('tmp/flow/A1/merge.md', 'прогон')
  assert.equal(flow('done', 'merge', '--evidence', 'tmp/flow/A1/merge.md').code, 0)
})
