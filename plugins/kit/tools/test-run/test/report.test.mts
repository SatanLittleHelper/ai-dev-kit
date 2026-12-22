import assert from 'node:assert/strict'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { cli, exists, freePort, PLAN, project, REPORT, RUN, serverCommand, write } from './support.mts'

const planText = '# Тест-план\n\n### T1. Вход (api)\n\n### T2. Выход (web)\n'

const summary = async (results: unknown) => {
  const root = project()
  write(root, PLAN, planText)
  write(root, 'tmp/results.json', JSON.stringify(results))
  return cli(root, 'summary', '--plan', PLAN, '--results', 'tmp/results.json')
}

test('без замечаний, провалов и пропусков отчёт не показывается', async () => {
  const { code, body } = await summary([{ id: 'T1', status: 'passed' }, { id: 'T2', status: 'passed' }])

  assert.equal(code, 0)
  assert.equal(body.verdict, 'ПРОЙДЕНО')
  assert.equal(body.showReport, false)
  assert.deepEqual(body.detailsOrder, [])
  assert.match(body.markdown, /\| 2 \| 2 \| 0 \| 0 \| 0 \|/)
})

test('замечания и пропуск требуют показа отчёта, успешные без подробностей', async () => {
  const notes = (await summary([{ id: 'T1', status: 'passed' }, { id: 'T2', status: 'notes' }])).body
  const skipped = (await summary([{ id: 'T1', status: 'passed' }, { id: 'T2', status: 'skipped', reason: 'нет доступа' }])).body

  assert.deepEqual([notes.showReport, notes.detailsOrder], [true, ['T2']])
  assert.deepEqual([skipped.showReport, skipped.detailsOrder], [true, []])
})

test('проваленные идут раньше замечаний в подробностях и таблице', async () => {
  const { body } = await summary([{ id: 'T1', status: 'notes' }, { id: 'T2', status: 'failed' }])

  assert.equal(body.showReport, true)
  assert.deepEqual(body.detailsOrder, ['T2', 'T1'])
  assert.ok(body.markdown.indexOf('| T2 |') < body.markdown.indexOf('| T1 |'))
})

test('провал важнее пропуска', async () => {
  assert.equal((await summary([{ id: 'T1', status: 'failed' }, { id: 'T2', status: 'skipped', reason: 'зависит от T1' }])).body.verdict, 'ЕСТЬ ОШИБКИ')
  assert.equal((await summary([{ id: 'T1', status: 'passed' }, { id: 'T2', status: 'skipped', reason: 'нет доступа' }])).body.verdict, 'ЕСТЬ ПРОПУСКИ')
})

test('без результата, с лишним id, повтором или пропуском без причины сводки нет', async () => {
  for (const results of [
    [{ id: 'T1', status: 'passed' }],
    [{ id: 'T1', status: 'passed' }, { id: 'T2', status: 'passed' }, { id: 'T3', status: 'passed' }],
    [{ id: 'T1', status: 'passed' }, { id: 'T1', status: 'passed' }, { id: 'T2', status: 'passed' }],
    [{ id: 'T1', status: 'passed' }, { id: 'T2', status: 'skipped' }],
    [{ id: 'T1', status: 'passed' }, { id: 'T2', status: 'ok' }],
    [{ id: 'T1', status: 'passed' }, { id: 'T2', status: ['failed'] }],
  ]) {
    const { code, body } = await summary(results)
    assert.equal(code, 1)
    assert.ok(body.problems.length)
  }
})

test('summary отклоняет повтор ID в плане', async () => {
  const root = project()
  write(root, PLAN, planText + '\n### T1. Дубликат\n')
  write(root, 'tmp/results.json', JSON.stringify([{ id: 'T1', status: 'passed' }, { id: 'T2', status: 'passed' }]))
  const { code, body } = await cli(root, 'summary', '--plan', PLAN, '--results', 'tmp/results.json')

  assert.equal(code, 1)
  assert.match(body.problems[0], /T1/)
})

test('browser-check требует профиль и headless без isolated', async () => {
  const root = project()
  const good = await cli(root, 'browser-check', '--args=@playwright/mcp@latest --headless --user-data-dir /tmp/profile')
  const quoted = await cli(root, 'browser-check', '--args=--headless --user-data-dir="/tmp/Project Profile=a"')
  const bad = await cli(root, 'browser-check', '--args=--isolated')

  assert.equal(good.body.profileDir, '/tmp/profile')
  assert.equal(quoted.body.profileDir, '/tmp/Project Profile=a')
  assert.equal(bad.code, 2)
  assert.equal(bad.body.problems.length, 3)
})

test('cleanup отказывает при живых процессах, затем удаляет только файлы прогона', async () => {
  const port = await freePort()
  const root = project({ apps: [{ name: 'api', start: serverCommand(port), ready: { port } }] })
  write(root, PLAN, planText)
  await cli(root, 'start', '--plan', PLAN, '--run', RUN, '--timeout', '15')
  write(root, REPORT, 'отчёт')
  write(root, `tmp/reports/${RUN}/T1.body`, 'x')
  write(root, 'tmp/reports/other.md', 'чужое')
  write(root, 'tmp/logs/foreign.log', 'чужое')

  const refused = await cli(root, 'cleanup')
  await cli(root, 'stop')
  const done = await cli(root, 'cleanup')

  assert.equal(refused.code, 2)
  assert.equal(done.code, 0)
  for (const path of [PLAN, REPORT, `tmp/reports/${RUN}`, 'tmp/logs/api.log', 'tmp/test-run-state.json', 'tmp/test-plans']) {
    assert.equal(exists(root, path), false, path)
  }
  assert.equal(exists(root, 'tmp/reports/other.md'), true)
  assert.equal(exists(root, 'tmp/logs/foreign.log'), true)
})

test('cleanup не удаляет пути, подменённые в состоянии', async () => {
  const root = project()
  write(root, 'src/keep.ts', 'x')
  write(root, 'tmp/test-run-state.json', JSON.stringify({ run: '..', planPath: 'src/keep.ts', reportPath: '../outside-test-report.md', apps: [] }))

  const { code } = await cli(root, 'cleanup')

  assert.equal(code, 0)
  assert.equal(exists(root, 'src/keep.ts'), true)
})

test('cleanup не удаляет артефакт из чужого каталога через ссылку', async () => {
  const root = project()
  write(root, 'docs/keep-test-plan.md', 'чужое')
  write(root, 'tmp/test-run-state.json', JSON.stringify({
    run: RUN, planPath: 'tmp/test-plans/keep-test-plan.md', reportPath: REPORT, apps: [],
  }))
  symlinkSync(join(root, 'docs'), join(root, 'tmp/test-plans'), 'dir')

  await cli(root, 'cleanup')

  assert.equal(exists(root, 'docs/keep-test-plan.md'), true)
})

test('cleanup допускает старое состояние без путей артефактов', async () => {
  const root = project()
  write(root, 'tmp/test-run-state.json', JSON.stringify({ startedAt: '2026-12-08T12:00:00Z', apps: [] }))
  assert.equal((await cli(root, 'cleanup')).code, 0)
})
