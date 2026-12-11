import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readBatch, writeBatch } from '../src/batch/store.mts'
import { batchSandbox } from './batch-sandbox.mts'
import { useFakeJira } from './support.mts'
import { roadmapMd, stateJson, stepLine, stepState, write } from '../../roadmap/test/support.mts'

const fake = useFakeJira()

test('I1: конкурентный запуск пакета создаёт одну карточку', async () => {
  const h = batchSandbox(fake, ['A1'])
  const { fingerprint } = await h.inspect()
  h.setDryRun(true)
  const dryRun = await h.run(['batch','create','--manifest',h.manifest,'--confirm',fingerprint])
  assert.notEqual(dryRun.code, 0)
  assert.equal(fake.state.submits, 0)
  fake.holdCreate('A1')
  const args = ['batch','create','--manifest',h.manifest,'--confirm',fingerprint,'--no-dry-run']
  const first = h.run(args)
  try {
    await Promise.race([fake.waitForSubmits(1), first.then(result => { throw new Error(result.stderr) })])
    const other = await h.run(args)
    assert.equal(other.code, 4)
  } finally { fake.releaseCreate('A1') }
  assert.equal((await first).code, 0)
  assert.equal(fake.state.submits, 1)
  assert.equal(h.roadmapTicket('A1'), 'ACD-101')
})

test('I2: неизвестный результат не отправляется повторно через resume', async () => {
  const h = batchSandbox(fake, ['A1'])
  const { fingerprint } = await h.inspect()
  fake.state.failMode = 'noKey'
  const created = await h.run(['batch', 'create', '--manifest', h.manifest, '--confirm', fingerprint])
  const resumed = await h.run(['batch', 'resume', 'roadmap-release'])
  assert.notEqual(created.code, 0)
  assert.match(resumed.stdout + resumed.stderr, /A1.*unknown|unknown.*A1/s)
  assert.equal(fake.state.submits, 1)
})

test('I3: истёкшая сессия блокирует inspect без POST', async () => {
  const h = batchSandbox(fake, ['A1']); fake.state.loggedIn = false
  const out = await h.run(['batch', 'inspect', '--manifest', h.manifest])
  assert.equal(out.code, 2); assert.equal(fake.state.submits, 0)
})

test('I4: допустимый preflight возвращает fingerprint без создания', async () => {
  const h = batchSandbox(fake, ['A1'])
  const out = await h.run(['batch', 'inspect', '--manifest', h.manifest])
  assert.equal(out.code, 0, out.stderr + out.stdout); assert.match(out.stdout, /fingerprint/); assert.equal(fake.state.submits, 0)
})

test('I5: неизвестное имя типа возвращает варианты', async () => {
  const h = batchSandbox(fake, ['A1'], { type: 'Sub-task' })
  fake.state.types = ['Задача', 'Подзадача']
  const out = await h.run(['batch', 'inspect', '--manifest', h.manifest])
  assert.equal(out.code, 3); assert.match(out.stdout + out.stderr, /Задача.*Подзадача/s); assert.equal(fake.state.submits, 0)
})

test('I6: предложенный тип проходит повторный inspect без создания', async () => {
  const h = batchSandbox(fake, ['A1'], { type: 'Sub-task' })
  fake.state.types = ['Задача', 'Подзадача']
  const rejected = await h.run(['batch', 'inspect', '--manifest', h.manifest])
  assert.equal(rejected.code, 3)
  await h.setType('Подзадача')
  const out = await h.run(['batch', 'inspect', '--manifest', h.manifest])
  assert.equal(out.code, 0, out.stderr + out.stdout); assert.match(out.stdout, /Подзадача/); assert.equal(fake.state.submits, 0)
})

test('I7: недопустимая пара parent/type блокирует preflight, допустимая пара проходит', async () => {
  const h = batchSandbox(fake, ['A1'], { parent: 'ACD-42' })
  fake.state.commonSubtaskParents = { 'ACD-42': false, 'ACD-43': false }
  fake.state.parentCreateActions = { 'ACD-42': false, 'ACD-43': true }
  let out = await h.run(['batch', 'inspect', '--manifest', h.manifest])
  assert.equal(out.code, 3); assert.equal(fake.state.submits, 0)
  assert.match(out.stdout + out.stderr, /родител|parent/i)
  await h.setParent('ACD-43')
  out = await h.run(['batch', 'inspect', '--manifest', h.manifest])
  assert.equal(out.code, 0, out.stderr + out.stdout); assert.equal(fake.state.submits, 0)
  assert.equal(JSON.parse(out.stdout).route, 'parent-action')
})

test('I8: отсутствие типа во всех формах блокирует пакет без POST', async () => {
  const h = batchSandbox(fake, ['A1'])
  fake.state.types = ['Задача']; fake.state.parentCreateActions = { 'ACD-42': false }
  const out = await h.run(['batch', 'inspect', '--manifest', h.manifest])
  assert.equal(out.code, 3); assert.equal(fake.state.submits, 0)
})

test('I9: общая форма создаёт подзадачу нужного типа с правильным parent', async () => {
  const h = batchSandbox(fake, ['A1'], { type: 'Подзадача', parent: 'ACD-42' })
  fake.state.types = ['Задача', 'Подзадача']
  fake.state.postDelayMs = 2100
  const inspected = await h.inspect()
  const out = await h.run(['batch', 'create', '--manifest', h.manifest, '--confirm', inspected.fingerprint])
  assert.equal(out.code, 0, out.stderr + out.stdout); assert.equal(fake.state.issues[0]?.type, 'Подзадача'); assert.equal(fake.state.issues[0]?.parent, 'ACD-42')
  assert.equal(fake.state.createClicks, 1)
  assert.equal(fake.state.submits, 1)
  assert.equal(fake.state.creationRoute, 'create-dialog')
  assert.equal(fake.state.parentActionsUsed, 0)
})

test('I10: контекст родителя создаёт подзадачу, которой нет в общей форме', async () => {
  const h = batchSandbox(fake, ['A1'], { type: 'Подзадача', parent: 'ACD-42' })
  fake.state.types = ['Задача']; fake.state.parentCreateActions = { 'ACD-42': true }
  const inspected = await h.inspect()
  const out = await h.run(['batch', 'create', '--manifest', h.manifest, '--confirm', inspected.fingerprint])
  assert.equal(out.code, 0, out.stderr + out.stdout); assert.equal(fake.state.issues[0]?.type, 'Подзадача'); assert.equal(fake.state.issues[0]?.parent, 'ACD-42')
  assert.equal(fake.state.creationRoute, 'parent')
})

test('I11: ключ сохраняется до недоступного чтения дочерней карточки', async () => {
  const h = batchSandbox(fake, ['A1']); fake.state.hideChildRead = true
  const inspected = await h.inspect()
  await h.run(['batch', 'create', '--manifest', h.manifest, '--confirm', inspected.fingerprint])
  const status = await h.run(['batch', 'status', 'roadmap-release'])
  assert.match(status.stdout, /ACD-101/); assert.match(status.stdout, /browse\/ACD-101/)
  assert.match(status.stdout, /A1.*TBD|parent.*unknown/i); assert.equal(h.roadmapTicket('A1'), 'TBD'); assert.equal(fake.state.submits, 1)
  fake.state.hideChildRead = true
  const resumed = await h.run(['batch', 'resume', 'roadmap-release'])
  assert.notEqual(resumed.code, 0)
  assert.match(resumed.stdout + resumed.stderr, /ACD-101.*browse\/ACD-101.*unknown/s)
  assert.equal(h.roadmapTicket('A1'), 'TBD')
  assert.equal(fake.state.submits, 1)
  assert.equal(readBatch(h.statePath).items[0]?.parentCheck, 'unknown')
})

test('I12: найденный вручную ключ восстанавливает unknown, очередь продолжает только resume', async () => {
  const h = batchSandbox(fake, ['A1', 'A2'], { A1: { status: 'unknown', reason: 'обрыв после POST' } })
  const submitsBeforeReconcile = fake.state.submits
  fake.state.issues.push({ key: 'ACD-101', project: 'ACD', type: 'Подзадача', summary: 'A1', description: '', parent: 'ACD-42' })
  const recovered = await h.run(['batch', 'reconcile', 'roadmap-release', 'A1', '--key', 'ACD-101'])
  assert.equal(recovered.code, 0, recovered.stderr + recovered.stdout)
  assert.equal(fake.state.submits, submitsBeforeReconcile)
  assert.equal(h.roadmapTicket('A1'), 'ACD-101')
  const resumed = await h.run(['batch', 'resume', 'roadmap-release'])
  assert.equal(resumed.code, 0)
  assert.equal(fake.state.submits - submitsBeforeReconcile, 1); assert.equal(fake.state.issues.filter(issue => issue.summary === 'A2').length, 1)
  assert.equal(h.roadmapTicket('A1'), 'ACD-101')
  const duplicate = batchSandbox(fake, ['A1','A2'], { A1: { status: 'created', key: 'ACD-101', parentCheck: 'match', roadmapWritten: true } })
  const duplicateState = readBatch(duplicate.statePath)
  duplicateState.items[1]!.status = 'unknown'
  writeBatch(duplicate.statePath, duplicateState)
  const duplicateResult = await duplicate.run(['batch', 'reconcile', 'roadmap-release', 'A2', '--key', 'ACD-101'])
  assert.notEqual(duplicateResult.code, 0)
  assert.equal(readBatch(duplicate.statePath).items[1]?.key, undefined)
  assert.equal(duplicate.roadmapTicket('A2'), 'TBD')

  const outside = batchSandbox(fake, ['A2'], { A1: { status: 'unknown', reason: 'обрыв после POST' } })
  write(outside.cwd, 'docs/rm/2026-01-01-rm-roadmap.md', roadmapMd(stepLine('A1', { jira: 'ACD-101' }), stepLine('A2')))
  write(outside.cwd, 'docs/rm/roadmap-state.json', stateJson([stepState('A1', { ticket: 'ACD-101' }), stepState('A2')], 'rm'))
  const outsideDuplicate = await outside.run(['batch', 'reconcile', 'roadmap-release', 'A2', '--key', 'ACD-101'])
  assert.notEqual(outsideDuplicate.code, 0)
  assert.equal(readBatch(outside.statePath).items[0]?.key, undefined)
  assert.equal(outside.roadmapTicket('A2'), 'TBD')
})

test('I13: правильный родитель подтверждается без дубля и обрабатывается следующий пункт', async () => {
  const h = batchSandbox(fake, ['A1', 'A2'], { A1: { status: 'created', key: 'ACD-101', parentCheck: 'unknown' } })
  fake.state.issues.push({ key: 'ACD-101', project: 'ACD', type: 'Подзадача', summary: 'A1', description: '', parent: 'ACD-42' })
  const out = await h.run(['batch', 'resume', 'roadmap-release'])
  assert.equal(out.code, 0, out.stderr + out.stdout); assert.equal(fake.state.submits, 1)
  assert.equal(h.roadmapTicket('A1'), 'ACD-101')
  assert.equal(fake.state.issues.filter(issue => issue.summary === 'A2').length, 1)

  const moved = batchSandbox(fake, ['A1'], { A1: { status: 'unknown', reason: 'обрыв после POST' } })
  const movedState = readBatch(moved.statePath)
  movedState.projectRoot = '/tmp/moved-jira-roadmap-copy'
  writeBatch(moved.statePath, movedState)
  const movedResume = await moved.run(['batch', 'resume', 'roadmap-release'])
  assert.notEqual(movedResume.code, 0)
  assert.match(movedResume.stdout + movedResume.stderr, /Корень проекта изменился/)
  assert.equal(fake.state.submits, 1)
  assert.equal(moved.roadmapTicket('A1'), 'TBD')

  const preflight = batchSandbox(fake, ['A1','A2'], { A1: { status: 'created', key: 'ACD-103', parentCheck: 'match' } })
  fake.state.issues.push({ key: 'ACD-103', project: 'ACD', type: 'Подзадача', summary: 'A1', description: '', parent: 'ACD-42' })
  fake.state.types = ['Задача']
  fake.state.parentCreateActions = { 'ACD-42': false }
  const stopped = await preflight.run(['batch', 'resume', 'roadmap-release'])
  assert.notEqual(stopped.code, 0)
  assert.match(stopped.stdout, /A1.*ACD-103.*A2.*queued/s)
  assert.match(stopped.stdout, /Подзадача/)
  assert.equal(fake.state.submits, 1)
})

test('I14: неверный parent на resume оставляет TBD и полный пункт сверки в отчёте', async () => {
  const h = batchSandbox(fake, ['A1', 'A2'], { A1: { status: 'created', key: 'ACD-101', parentCheck: 'unknown' } })
  fake.state.issues.push({ key: 'ACD-101', project: 'ACD', type: 'Подзадача', summary: 'A1', description: '', parent: 'ACD-99' })
  const out = await h.run(['batch', 'resume', 'roadmap-release'])
  assert.equal(out.code, 1); assert.equal(fake.state.submits, 0)
  assert.match(out.stdout, /A1.*ACD-101.*browse\/ACD-101.*ACD-42.*A2/s)
  assert.equal(h.roadmapTicket('A1'), 'TBD')

  const corrected = batchSandbox(fake, ['A1'], { A1: { status: 'unknown', reason: 'обрыв после POST' } })
  fake.state.issues.push(
    { key: 'ACD-102', project: 'ACD', type: 'Подзадача', summary: 'wrong', description: '', parent: 'ACD-99' },
    { key: 'ACD-103', project: 'ACD', type: 'Подзадача', summary: 'right', description: '', parent: 'ACD-42' },
  )
  const wrongKey = await corrected.run(['batch', 'reconcile', 'roadmap-release', 'A1', '--key', 'ACD-102'])
  assert.notEqual(wrongKey.code, 0)
  assert.equal(readBatch(corrected.statePath).items[0]?.key, 'ACD-102')
  await corrected.run(['batch', 'reconcile', 'roadmap-release', 'A1', '--absent'])
  const absentState = readBatch(corrected.statePath).items[0]!
  assert.equal(absentState.status, 'confirmed-absent')
  assert.equal(absentState.key, undefined)
  assert.equal(absentState.url, undefined)
  assert.deepEqual(absentState.rejectedKeys, ['ACD-102'])
  const rechecked = await corrected.inspect()
  fake.state.failMode = 'noKey'
  const retryUnknown = await corrected.run(['batch', 'resume', 'roadmap-release', '--manifest', corrected.manifest, '--confirm', rechecked.fingerprint])
  assert.notEqual(retryUnknown.code, 0)
  assert.equal(readBatch(corrected.statePath).items[0]?.key, undefined)
  fake.state.failMode = 'none'
  const rightKey = await corrected.run(['batch', 'reconcile', 'roadmap-release', 'A1', '--key', 'ACD-103'])
  assert.equal(rightKey.code, 0, rightKey.stdout + rightKey.stderr)
  assert.equal(corrected.roadmapTicket('A1'), 'ACD-103')
  assert.deepEqual(readBatch(corrected.statePath).items[0]?.rejectedKeys, ['ACD-102'])
})

test('I15: подтверждённое отсутствие разрешает только подтверждённую новую попытку', async () => {
  const h = batchSandbox(fake, ['A1'], {})
  const { fingerprint } = await h.inspect()
  fake.state.failMode = 'noKey'
  const unknown = await h.run(['batch', 'create', '--manifest', h.manifest, '--confirm', fingerprint])
  assert.notEqual(unknown.code, 0)
  await h.run(['batch', 'reconcile', 'roadmap-release', 'A1', '--absent'])
  const updated = h.manifest
  fake.state.failMode = 'none'
  const reinspected = await h.inspect()
  const stale = await h.run(['batch', 'resume', 'roadmap-release', '--manifest', updated, '--confirm', fingerprint])
  assert.notEqual(stale.code, 0)
  assert.equal(fake.state.submits, 1)
  const out = await h.run(['batch', 'resume', 'roadmap-release', '--manifest', updated, '--confirm', reinspected.fingerprint])
  assert.equal(out.code, 0, out.stderr + out.stdout); assert.equal(fake.state.submits, 2)
  assert.match(readBatch(h.statePath).items[0]?.key ?? '', /^ACD-/)
})

test('I16: родитель в начальном статусе берётся в работу один раз перед первой подзадачей', async () => {
  const h = batchSandbox(fake, ['A1', 'A2'], { type: 'Подзадача', parent: 'ACD-42' })
  fake.state.types = ['Задача']
  fake.state.issues.push({ key: 'ACD-42', project: 'ACD', type: 'Задача', summary: 'Родитель', description: '', status: 'Open' })
  fake.state.transitionOptions = [{ label: 'В работе', destination: 'В работе' }]
  const inspected = await h.inspect()
  const out = await h.run(['batch', 'create', '--manifest', h.manifest, '--confirm', inspected.fingerprint])
  assert.equal(out.code, 0, out.stderr + out.stdout)
  assert.equal(fake.state.transitions, 1)
  assert.equal(fake.state.issues.find(issue => issue.key === 'ACD-42')?.status, 'В работе')
  assert.equal(fake.state.issues.filter(issue => issue.parent === 'ACD-42').length, 2)
})

test('I17: родитель уже в работе не переводится', async () => {
  const h = batchSandbox(fake, ['A1'], { type: 'Подзадача', parent: 'ACD-42' })
  fake.state.types = ['Задача']
  fake.state.issues.push({ key: 'ACD-42', project: 'ACD', type: 'Задача', summary: 'Родитель', description: '', status: 'В работе' })
  fake.state.transitionOptions = [{ label: 'В работе', destination: 'В работе' }]
  const inspected = await h.inspect()
  const out = await h.run(['batch', 'create', '--manifest', h.manifest, '--confirm', inspected.fingerprint])
  assert.equal(out.code, 0, out.stderr + out.stdout)
  assert.equal(fake.state.transitions, 0)
})

test('I18: отказ перехода родителя не отменяет создание и попадает в отчёт', async () => {
  const h = batchSandbox(fake, ['A1'], { type: 'Подзадача', parent: 'ACD-42' })
  fake.state.types = ['Задача']
  fake.state.issues.push({ key: 'ACD-42', project: 'ACD', type: 'Задача', summary: 'Родитель', description: '', status: 'Open' })
  fake.state.transitionOptions = [{ label: 'В работе', destination: 'В работе' }]
  fake.state.transitionMode = 'rejected'
  const inspected = await h.inspect()
  const out = await h.run(['batch', 'create', '--manifest', h.manifest, '--confirm', inspected.fingerprint])
  assert.equal(out.code, 0, out.stderr + out.stdout)
  assert.equal(fake.state.issues.filter(issue => issue.parent === 'ACD-42').length, 1)
  assert.match(JSON.parse(out.stdout).warnings.join('\n'), /ACD-42/)
})

test('I19: ключ подзадачи, не появившейся в списке родителя, даёт unknown с названием и родителем', async () => {
  const h = batchSandbox(fake, ['A1'], { type: 'Подзадача', parent: 'ACD-42' })
  fake.state.types = ['Задача']; fake.state.freezeSubtaskList = true
  const inspected = await h.inspect()
  const out = await h.run(['batch', 'create', '--manifest', h.manifest, '--confirm', inspected.fingerprint])
  assert.notEqual(out.code, 0)
  assert.equal(fake.state.submits, 1)
  const item = readBatch(h.statePath).items[0]!
  assert.equal(item.status, 'unknown')
  assert.match(item.reason ?? '', /A1/)
  assert.match(item.reason ?? '', /ACD-42/)
})
