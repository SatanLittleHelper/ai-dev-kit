import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { closeStep } from '../src/close.mts'
import { processRunner } from '../src/git.mts'
import { serializeState } from '../src/state.mts'
import { PLAN, PLAN_TEXT, TESTS, TESTS_TEXT, closeRepo, flowDonePr, flowStub, okTime, read, realFlowTask, sha, snapshot, stateOf, stepIn, taskWith, tempDir, write } from './support.mts'

const ARCHIVE = 'tmp/archive/rm/b1'
const snapshotOf = (dir: string): string => JSON.stringify(readdirSync(dir).sort().map(name => [name, sha(readFileSync(join(dir, name), 'utf8'))])) // содержимое каталога архива
const MD = 'docs/rm/2026-12-01-rm-roadmap.md'
type Hashes = { plan: string; tests: string }
const closed = (root: string, hashes: Hashes, days = 1.2, extra: object = {}) =>
  closeStep(root, 'B1', { roadmap: 'rm', run: flowStub({ default: okTime(days, taskWith(hashes)) }), ...extra } as Parameters<typeof closeStep>[2])
const notFound = { result: 'blocked', kind: 'not-found', reason: 'нет', task: { found: false } }

function assertClosed(root: string, hashes: Hashes, days: number, label = ''): void {
  assert.equal(read(root, `${ARCHIVE}/2026-12-02-KEY-7-b1.md`), PLAN_TEXT, label)
  assert.equal(read(root, `${ARCHIVE}/2026-12-02-KEY-7-b1-tests.md`), TESTS_TEXT, label)
  assert.equal(read(root, `${ARCHIVE}/2026-12-02-KEY-7-b1.md.sha256`).trim(), hashes.plan, label)
  assert.equal(read(root, `${ARCHIVE}/2026-12-02-KEY-7-b1-tests.md.sha256`).trim(), hashes.tests, label)
  assert.equal(existsSync(join(root, PLAN)) || existsSync(join(root, TESTS)), false, label)
  assert.equal(existsSync(join(root, 'docs/rm/steps/b1/2026-12-02-b1-design.md')), true, label) // спека остаётся: на неё опираются стадии flow до done pr
  assert.match(read(root, MD), /- \[x\] B1/, label)
  assert.match(read(root, MD), /Осталось[^\n]*\|\s*2–4д\s*\|\s*2–4д/, label)
  const step = stepIn(root, 'B1')
  assert.deepEqual([step.status, step.planPath, step.testPlanPath, step.estimate?.actualDays], ['closed', null, null, days], label)
  assert.equal(existsSync(join(root, 'docs/rm/roadmap-state.json')), true, label)
}

// Архивная копия плана с заданным текстом и записанным рядом хешем (для отрицательных сценариев I3).
function writeArchive(root: string, text: string, recorded: string): void {
  write(root, `${ARCHIVE}/2026-12-02-KEY-7-b1.md`, text)
  write(root, `${ARCHIVE}/2026-12-02-KEY-7-b1.md.sha256`, `${recorded}\n`)
}

test('I1: штатное закрытие шага', () => {
  const { root, hashes } = closeRepo()
  const result = closed(root, hashes)
  assert.equal(result.result, 'ok')
  assertClosed(root, hashes, 1.2)
  assert.equal(stepIn(root, 'B2').status, 'not-started')
})

test('I2: closed пишется последним; настоящий flow done pr отказывает до конца закрытия; повтор через настоящий flow time достраивает', () => {
  const run = processRunner(process.env) // настоящие flow time и git
  for (const point of ['copy', 'checkbox', 'plan-1', 'plan-2'] as const) {
    const { root, hashes } = closeRepo()
    realFlowTask(root)
    const failed = closeStep(root, 'B1', { roadmap: 'rm', run, hooks: { failAfter: point } })
    assert.equal(failed.result, 'blocked', point)
    assert.deepEqual([stepIn(root, 'B1').status, stepIn(root, 'B1').planPath], ['implemented', PLAN], point)
    const asked = { count: 0 }
    const donePr = () => flowDonePr(root, 'KEY-7', asked)
    const refused = donePr()
    assert.equal(refused.result, 'blocked', point)
    assert.match(refused.reason ?? '', /ещё не закрыт/, point) // отказ именно из-за незакрытого шага
    assert.equal(asked.count, 0, point) // до закрытия шага к PR не обращаются

    assert.equal((closeStep(root, 'B1', { roadmap: 'rm', run })).result, 'ok', point) // плана на диске уже может не быть, closeReady остаётся истинным
    assertClosed(root, hashes, 0.2, point) // история задачи — один час, 1 / 6 = 0.2
    const after = donePr()
    assert.equal(after.result, 'ok', point)
    assert.equal(JSON.parse(readFileSync(join(root, 'tmp/flow/KEY-7.json'), 'utf8')).stages.find((stage: { name: string }) => stage.name === 'pr').status, 'done', point)
  }
})

test('I3: архив не принимается при любом расхождении', () => {
  const same = { plan: sha(PLAN_TEXT), tests: sha(TESTS_TEXT) }
  const cases: [string, () => { text: string; recorded: string; hashes: Hashes } | undefined][] = [
    ['хеш рядом не равен', () => ({ text: PLAN_TEXT, recorded: sha('другое'), hashes: same })],
    ['согласован с копией, но не с flow', () => ({ text: PLAN_TEXT, recorded: sha(PLAN_TEXT), hashes: { ...same, plan: sha('иная редакция') } })],
    ['пустая копия', () => ({ text: '', recorded: sha(''), hashes: same })],
    ['нет ни исходника, ни копии', () => undefined],
  ]
  for (const [name, build] of cases) {
    const { root } = closeRepo()
    rmSync(join(root, PLAN)) // исходного плана нет: решение зависит только от архива
    const prepared = build()
    if (prepared) writeArchive(root, prepared.text, prepared.recorded)
    const before = snapshot(root)
    const result = closed(root, prepared?.hashes ?? same)
    assert.equal(result.result, 'blocked', name)
    assert.match(result.reason ?? '', /2026-12-02-KEY-7-b1\.md/, name)
    assert.equal(snapshot(root), before, name)
    assert.equal(stepIn(root, 'B1').status, 'implemented', name)
  }
})

test('I3b: (кейс I3) пустой зарегистрированный документ отклоняется предпроверкой без изменений, архив и чекбокс не создаются', () => {
  for (const dryRun of [false, true]) {
    const { root } = closeRepo()
    writeFileSync(join(root, PLAN), '') // пустой план, хеш пустого файла зарегистрирован во flow
    const before = snapshot(root)
    const result = closed(root, { plan: sha(''), tests: sha(TESTS_TEXT) }, 1, { dryRun })
    assert.equal(result.result, 'blocked', `dry=${dryRun}`)
    assert.match(result.reason ?? '', /пуст/)
    assert.equal(snapshot(root), before)
  }
})

test('I4: готовность и источник actualDays', () => {
  const same = { plan: sha(PLAN_TEXT), tests: sha(TESTS_TEXT) }
  const { root, hashes } = closeRepo()
  const stub = flowStub({ default: okTime(9, taskWith(hashes)), 'docs/rm/steps/b1|5': okTime(1.7, taskWith(hashes)) })
  const first = closeStep(root, 'B1', { roadmap: 'rm', gap: 5, run: stub })
  assert.equal(first.result, 'ok')
  assert.ok(stub.calls.some(args => args.slice(-4).join(' ') === '--step-dir docs/rm/steps/b1 --gap 5'))
  assert.equal(stepIn(root, 'B1').estimate?.actualDays, 1.7)
  assert.equal(stepIn(root, 'B2').estimate?.actualDays, null)

  const attempt = (reply: object, extra: object = {}, repoOptions: object = {}) => {
    const repo = closeRepo(repoOptions)
    const before = snapshot(repo.root)
    const result = closeStep(repo.root, 'B1', { roadmap: 'rm', run: flowStub({ default: reply }), ...extra } as Parameters<typeof closeStep>[2])
    return { repo, result, before }
  }
  const notReady = attempt(okTime(1, taskWith(same, { closeReady: false, reason: 'review не закрыт' })), { days: 2 })
  assert.equal(notReady.result.result, 'blocked'); assert.match(notReady.result.reason ?? '', /review не закрыт/); assert.equal(snapshot(notReady.repo.root), notReady.before)
  for (const kind of ['ambiguous', 'error']) {
    const answer = attempt({ result: 'blocked', kind, reason: kind, task: { found: false } }, { days: 2 })
    assert.equal(answer.result.result, 'blocked', kind); assert.equal(snapshot(answer.repo.root), answer.before, kind)
  }
  assert.equal(attempt(okTime(1, taskWith(same)), {}, { status: 'plan-drafted' }).result.result, 'ok') // синхронизация не довела шаг до implemented, но review закрыт

  const noData = { result: 'blocked', kind: 'no-data', reason: 'нет', task: taskWith(same) }
  const manual = attempt(noData, { days: 2 })
  assert.equal(manual.result.result, 'ok'); assert.equal(stepIn(manual.repo.root, 'B1').estimate?.actualDays, 2)
  assert.equal(stepIn(attempt(okTime(1.2, taskWith(same)), { days: 3 }).repo.root, 'B1').estimate?.actualDays, 3)
  const renamed = closeRepo() // шаг записан под ключом KEY-7, но работа велась под KEY-8: файлы названы так, как их выдаёт targetPath
  const renameTo = (from: string, to: string): void => { writeFileSync(join(renamed.root, to), read(renamed.root, from)); rmSync(join(renamed.root, from)) }
  renameTo(PLAN, 'docs/rm/steps/b1/2026-12-02-KEY-8-b1.md'); renameTo(TESTS, 'docs/rm/steps/b1/2026-12-02-KEY-8-b1-tests.md')
  writeFileSync(join(renamed.root, 'docs/rm/roadmap-state.json'), read(renamed.root, 'docs/rm/roadmap-state.json').replace(PLAN, 'docs/rm/steps/b1/2026-12-02-KEY-8-b1.md').replace(TESTS, 'docs/rm/steps/b1/2026-12-02-KEY-8-b1-tests.md'))
  const task8 = { found: true, id: 'KEY-8', closeReady: true, documents: { plan: { path: 'docs/rm/steps/b1/2026-12-02-KEY-8-b1.md', hash: same.plan }, testPlan: { path: 'docs/rm/steps/b1/2026-12-02-KEY-8-b1-tests.md', hash: same.tests } } }
  assert.equal((closeStep(renamed.root, 'B1', { roadmap: 'rm', run: flowStub({ default: okTime(1, task8) }) })).result, 'ok')
  for (const days of [0, -1, Number.NaN]) assert.equal(attempt(noData, { days }).result.result, 'blocked')
  for (const odd of [{}, { result: 'ok' }, { result: 'ok', days: 1, task: { found: true, id: 'KEY-7', closeReady: true } }, { result: 'ok', days: 1, task: { found: true, id: 'KEY-7', closeReady: true, documents: { plan: { path: PLAN, hash: 'не-хеш' } } } }, { result: 'blocked', kind: 'no-data', reason: 'нет', task: { found: false } }, { result: 'blocked', kind: 'выдумка', task: {} }, { ...okTime(1, taskWith(same)), rawCode: 1 }, { ...noData, rawCode: 0 }]) {
    const answer = attempt(odd, { days: 2 })
    assert.equal(answer.result.result, 'blocked', JSON.stringify(odd)) // неожиданная форма или несовместимый код — отказ без изменений
    assert.equal(snapshot(answer.repo.root), answer.before)
  }
  for (const gap of [0, -1, Number.NaN]) assert.equal(attempt(okTime(1, taskWith(same)), { gap }).result.result, 'blocked')
})

test('I5: not-found без noFlow отклоняется, с флагом работает', () => {
  const { root, hashes } = closeRepo()
  const refused = closeStep(root, 'B1', { roadmap: 'rm', run: flowStub({ default: notFound }) })
  assert.equal(refused.result, 'blocked'); assert.match(refused.reason ?? '', /--no-flow/)
  assert.equal(stepIn(root, 'B1').status, 'implemented')

  assert.equal((closeStep(root, 'B1', { roadmap: 'rm', noFlow: true, run: flowStub({ default: notFound }) })).result, 'blocked') // без days
  assert.equal((closeStep(root, 'B1', { roadmap: 'rm', noFlow: true, days: 1, run: flowStub({ default: notFound }) })).result, 'ok')
  assertClosed(root, hashes, 1)
  const early = closeRepo({ status: 'plan-drafted' })
  assert.equal((closeStep(early.root, 'B1', { roadmap: 'rm', noFlow: true, days: 1, run: flowStub({ default: notFound }) })).result, 'blocked')
})

test('I6: данные времени', () => {
  const { root, hashes } = closeRepo()
  const before = snapshot(root)
  const noData = { result: 'blocked', kind: 'no-data', reason: 'нет', task: taskWith(hashes) }
  const asked = closeStep(root, 'B1', { roadmap: 'rm', run: flowStub({ default: noData }) })
  assert.equal(asked.result, 'needs-input'); assert.match(asked.result === 'needs-input' ? asked.question : '', /--days/)
  for (const kind of ['ambiguous', 'error']) {
    const answer = closeStep(root, 'B1', { roadmap: 'rm', run: flowStub({ default: { result: 'blocked', kind, reason: kind, task: { found: false } } }) })
    assert.equal(answer.result, 'blocked', kind)
  }
  assert.equal(snapshot(root), before)
})

test('I7: источник файлов плана', () => {
  const lost = closeRepo()
  writeFileSync(join(lost.root, 'docs/rm/roadmap-state.json'), read(lost.root, 'docs/rm/roadmap-state.json').replace(`"planPath": "${PLAN}"`, '"planPath": null'))
  assert.equal(closed(lost.root, lost.hashes).result, 'ok')
  assertClosed(lost.root, lost.hashes, 1.2, 'planPath пуст, источник — task.documents')

  const manual = closeRepo()
  const result = closeStep(manual.root, 'B1', { roadmap: 'rm', noFlow: true, days: 1, run: flowStub({ default: notFound }) })
  assert.equal(result.result, 'ok')
  assertClosed(manual.root, manual.hashes, 1, '--no-flow, пути из состояния роадмапа')

  const emptied = closeRepo() // папка шага без спеки: после архивации пуста и удаляется
  rmSync(join(emptied.root, 'docs/rm/steps/b1/2026-12-02-b1-design.md'))
  assert.equal((closeStep(emptied.root, 'B1', { roadmap: 'rm', noFlow: true, days: 1, run: flowStub({ default: notFound }) })).result, 'ok')
  assert.equal(existsSync(join(emptied.root, 'docs/rm/steps/b1')), false)

  // прерывание после удаления пустой папки и до записи closed: повтор опирается только на архив
  const interrupted = closeRepo()
  rmSync(join(interrupted.root, 'docs/rm/steps/b1/2026-12-02-b1-design.md'))
  const noFlow = { roadmap: 'rm', noFlow: true, days: 1, run: flowStub({ default: notFound }) }
  assert.equal((closeStep(interrupted.root, 'B1', { ...noFlow, hooks: { failAfter: 'isolation' } })).result, 'blocked')
  assert.equal(existsSync(join(interrupted.root, 'docs/rm/steps/b1')), false) // папка уже удалена
  const archiveBefore = snapshotOf(join(interrupted.root, ARCHIVE))
  assert.equal((closeStep(interrupted.root, 'B1', noFlow)).result, 'ok')
  assert.equal(snapshotOf(join(interrupted.root, ARCHIVE)), archiveBefore) // архив не изменён
  assert.equal(stepIn(interrupted.root, 'B1').status, 'closed')

  // вторая реально прерванная операция: после удаления папки пропала одна из двух архивных копий — повтор отказывает
  const damaged = closeRepo()
  rmSync(join(damaged.root, 'docs/rm/steps/b1/2026-12-02-b1-design.md'))
  assert.equal((closeStep(damaged.root, 'B1', { ...noFlow, hooks: { failAfter: 'isolation' } })).result, 'blocked')
  rmSync(join(damaged.root, ARCHIVE, '2026-12-02-KEY-7-b1-tests.md')) // исчезла копия тест-плана
  const remaining = snapshotOf(join(damaged.root, ARCHIVE))
  const refused = closeStep(damaged.root, 'B1', noFlow)
  assert.equal(refused.result, 'blocked')
  assert.match(refused.reason ?? '', /2026-12-02-KEY-7-b1-tests\.md/) // назван отсутствующий файл
  assert.notEqual(stepIn(damaged.root, 'B1').status, 'closed')
  assert.equal(snapshotOf(join(damaged.root, ARCHIVE)), remaining) // оставшийся архив не тронут
})

test('I8: устаревший путь состояния останавливает закрытие', () => {
  const { root, hashes } = closeRepo()
  const before = snapshot(root)
  const moved = taskWith({ plan: hashes.plan, tests: hashes.tests }, { documents: { plan: { path: 'docs/rm/steps/b1/2026-12-02-b1-new.md', hash: hashes.plan }, testPlan: { path: TESTS, hash: hashes.tests } } })
  const stale = closeStep(root, 'B1', { roadmap: 'rm', run: flowStub({ default: okTime(1, moved) }) })
  assert.equal(stale.result, 'blocked'); assert.match(stale.reason ?? '', /mark.*--replace/)
  const combined = closeStep(root, 'B1', { roadmap: 'rm', run: flowStub({ default: okTime(1, taskWith({ plan: hashes.plan })) }) }) // flow знает только совмещённый план, а состояние хранит testPlanPath
  assert.equal(combined.result, 'blocked'); assert.match(combined.reason ?? '', /--clear test-plan/)
  assert.equal(snapshot(root), before)
})

test('I9: путь плана вне папки шага или с чужим именем', () => {
  for (const [path, text] of [['docs/rm/steps/b2/2026-12-02-b2-design.md', '# Дизайн B2\n'], ['docs/rm/steps/b1/notes.txt', 'заметки'], ['docs/rm/steps/b1/2026-12-02-b1-design.md', '# Дизайн\n'], ['docs/rm/steps/b1/2026-12-02-KEY-7-b1-tests.md', TESTS_TEXT], ['docs/rm/steps/b1/2026-12-02-notes.md', 'датированные заметки без идентификатора шага'], ['docs/rm/steps/b1/2026-12-02-KEY-7-b1-notes.md', 'датированные заметки с идентификатором шага']] as const) {
    const { root } = closeRepo()
    write(root, path, text)
    writeFileSync(join(root, 'docs/rm/roadmap-state.json'), read(root, 'docs/rm/roadmap-state.json').replace(`"planPath": "${PLAN}"`, `"planPath": "${path}"`)) // последний случай: файл другой роли в поле плана

    const before = snapshot(root)
    const result = closeStep(root, 'B1', { roadmap: 'rm', noFlow: true, days: 1, run: flowStub({ default: notFound }) })
    assert.equal(result.result, 'blocked', path)
    assert.match(result.reason ?? '', new RegExp(path.split('/').at(-1)?.replaceAll('.', '\\.') ?? path))
    assert.equal(snapshot(root), before, path)
  }
})

test('I9b: stepFolder-ссылка на внешний каталог отклоняется, внешний файл цел', () => {
  const outside = tempDir()
  write(outside, '2026-12-02-KEY-7-b1.md', PLAN_TEXT)
  write(outside, '2026-12-02-KEY-7-b1-tests.md', TESTS_TEXT) // оба ожидаемых документа с корректными именами
  const { root } = closeRepo()
  rmSync(join(root, 'docs/rm/steps/b1'), { recursive: true })
  symlinkSync(outside, join(root, 'docs/rm/steps/b1'))
  const before = snapshot(root)
  const result = closeStep(root, 'B1', { roadmap: 'rm', noFlow: true, days: 1, run: flowStub({ default: notFound }) })
  assert.equal(result.result, 'blocked')
  assert.match(result.reason ?? '', /за пределы|stepFolder/) // отказ именно из-за выхода папки шага за пределы worktree
  assert.equal(read(outside, '2026-12-02-KEY-7-b1.md'), PLAN_TEXT)
  assert.equal(read(outside, '2026-12-02-KEY-7-b1-tests.md'), TESTS_TEXT)
  assert.equal(snapshot(root), before)
  const escaping = closeRepo()
  writeFileSync(join(escaping.root, 'docs/rm/roadmap-state.json'), read(escaping.root, 'docs/rm/roadmap-state.json').replace('"stepFolder": "docs/rm/steps/b1/"', '"stepFolder": "docs/rm/steps/../../../b1/"'))
  assert.equal((closeStep(escaping.root, 'B1', { roadmap: 'rm', noFlow: true, days: 1, run: flowStub({ default: notFound }) })).result, 'blocked')
})

test('I10c: исходник изменился во время копирования — отказ, архив не остаётся, изменение сохранено', () => {
  const { root, hashes } = closeRepo()
  const untouched = ['docs/rm/2026-12-01-rm-roadmap.md', 'docs/rm/roadmap-state.json', 'docs/rm/steps/b1/2026-12-02-b1-design.md', TESTS].map(file => [file, read(root, file)] as const)
  const result = closed(root, hashes, 1, { hooks: { mutateSource: true } })
  assert.equal(result.result, 'blocked')
  assert.match(result.reason ?? '', /изменился во время копирования|не равен ожидаемому/)
  assert.equal(read(root, PLAN), `${PLAN_TEXT}x`) // дописанный байт сохранён: команда не откатывает чужие изменения
  assert.equal(existsSync(join(root, ARCHIVE)), false)
  for (const [file, text] of untouched) assert.equal(read(root, file), text, file)
})

test('I10b: символическая ссылка на каталог архива наружу отклоняется до изменений', () => {
  const outside = tempDir()
  for (const [link, target] of [['tmp/archive/rm', outside], ['tmp/archive/rm/b1', outside], ['tmp/archive/rm', join(outside, 'нет-такого')]] as const) { // последняя — битая ссылка
    const { root, hashes } = closeRepo()
    mkdirSync(join(root, dirname(link)), { recursive: true })
    symlinkSync(target, join(root, link))
    const before = snapshot(root)
    for (const dryRun of [false, true]) {
      const result = closed(root, hashes, 1, { dryRun })
      assert.equal(result.result, 'blocked', `${link} dry=${dryRun}`)
      assert.match(result.reason ?? '', /выходит за пределы репозитория|битая ссылка/)
    }
    assert.equal(snapshot(root), before)
    assert.deepEqual(readdirSync(outside), []) // внешний каталог не тронут
  }
})

test('I10a: продолжение с одиночным .sha256 и сохранность конфликтующей пары', () => {
  const resumed = closeRepo()
  write(resumed.root, `${ARCHIVE}/2026-12-02-KEY-7-b1.md.sha256`, `${resumed.hashes.plan}\n`) // процесс умер между публикациями
  assert.equal(closed(resumed.root, resumed.hashes).result, 'ok')
  assertClosed(resumed.root, resumed.hashes, 1.2)

  const conflict = closeRepo()
  write(conflict.root, `${ARCHIVE}/2026-12-02-KEY-7-b1.md`, 'чужая копия')
  write(conflict.root, `${ARCHIVE}/2026-12-02-KEY-7-b1.md.sha256`, `${sha('чужая копия')}\n`)
  const before = snapshot(conflict.root)
  assert.equal(closed(conflict.root, conflict.hashes).result, 'blocked')
  assert.equal(snapshot(conflict.root), before) // существующая пара не перезаписана и не удалена
})

test('I10: сбой копирования и записи sha откатывает файлы этого запуска', () => {
  const cases = [
    { hooks: { failCopyOn: 2 }, message: /сбоя копирования/ },
    { hooks: { failShaWrite: true }, message: /сбоя записи sha256/ },
    { hooks: { failBetweenRenames: true }, message: /сбоя между публикациями/ },
  ]
  for (const { hooks, message } of cases) {
    const { root, hashes } = closeRepo()
    const before = snapshot(root)
    const result = closed(root, hashes, 1, { hooks })
    assert.equal(result.result, 'blocked', JSON.stringify(hooks))
    assert.match(result.reason ?? '', message)
    assert.equal(snapshot(root), before, JSON.stringify(hooks))
    assert.equal(existsSync(join(root, ARCHIVE)), false, JSON.stringify(hooks))
  }
})

test('I12: расхождение файла между чтением и записью', () => {
  for (const file of ['docs/rm/roadmap-state.json', MD]) {
    const { root, hashes } = closeRepo()
    let touched = false
    const beforeWrite = (target: string): void => { if (!touched && target === join(root, file)) { touched = true; appendFileSync(join(root, file), ' ') } }
    const result = closed(root, hashes, 1, { hooks: { beforeWrite } })
    assert.equal(result.result, 'blocked', file)
    assert.match(result.reason ?? '', /изменён другим процессом/)
    assert.equal(read(root, file).endsWith(' '), true, 'чужое изменение сохранено')
  }
})

test('I13: шаг без estimate закрывается без калибровки', () => {
  const { root, hashes } = closeRepo({ noEstimate: true })
  const result = closed(root, hashes)
  assert.equal(result.result, 'ok')
  assert.match(JSON.stringify(result.warnings), /калибровка пропущена/)
  assert.deepEqual([stepIn(root, 'B1').status, stepIn(root, 'B1').estimate], ['closed', null])
})

test('I15: dry-run показывает те же отказы и ничего не меняет', () => {
  const conflict = closeRepo()
  write(conflict.root, `${ARCHIVE}/2026-12-02-KEY-7-b1.md`, 'чужая копия')
  write(conflict.root, `${ARCHIVE}/2026-12-02-KEY-7-b1.md.sha256`, `${sha('чужая копия')}\n`)
  const conflictBefore = snapshot(conflict.root)
  const previewConflict = closeStep(conflict.root, 'B1', { roadmap: 'rm', dryRun: true, run: flowStub({ default: okTime(1, taskWith(conflict.hashes)) }) })
  assert.equal(previewConflict.result, 'blocked') // тот же отказ, что у реального запуска
  assert.equal(snapshot(conflict.root), conflictBefore)


  const { root, hashes } = closeRepo()
  const run = flowStub({ default: okTime(1.2, taskWith(hashes)) })
  const before = snapshot(root)
  const result = closeStep(root, 'B1', { roadmap: 'rm', dryRun: true, run })
  assert.equal(result.result, 'ok')
  assert.equal(result.actualDays, 1.2)
  assert.ok(result.actions.length >= 5)
  assert.match(JSON.stringify(result.actions), /2026-12-02-KEY-7-b1\.md/)
  assert.equal(snapshot(root), before)
})

test('I16: закрытый, неизвестный и неоднозначный шаги', () => {
  const done = closeRepo()
  assert.equal(closed(done.root, done.hashes).result, 'ok')
  const again = closed(done.root, done.hashes)
  assert.equal(again.result, 'blocked'); assert.match(again.reason ?? '', /уже закрыт/)

  const { root, hashes } = closeRepo()
  assert.equal((closeStep(root, 'Z9', { roadmap: 'rm', run: flowStub({ default: okTime(1, taskWith(hashes)) }) })).result, 'blocked')
  write(root, 'docs/other/2026-12-01-other-roadmap.md', read(root, MD))
  write(root, 'docs/other/roadmap-state.json', read(root, 'docs/rm/roadmap-state.json'))
  const ambiguous = closeStep(root, 'B1', { run: flowStub({ default: okTime(1, taskWith(hashes)) }) })
  assert.equal(ambiguous.result, 'needs-input'); assert.deepEqual([...(ambiguous.result === 'needs-input' ? ambiguous.options : [])].sort(), ['other', 'rm'])
})

const withBlocked = (root: string, blockedBy: string[]): void => {
  const state = stateOf(root)
  state.steps[0].blockedBy = blockedBy
  write(root, 'docs/rm/roadmap-state.json', serializeState(state))
}

test('I17 (U17): ожидающий шаг не закрывается, файлы целые', () => {
  const { root, hashes } = closeRepo()
  withBlocked(root, ['analyst'])
  const before = snapshot(root)
  const result = closed(root, hashes)
  assert.equal(result.result, 'blocked')
  assert.match(result.reason ?? '', /analyst/)
  assert.match(result.reason ?? '', /--unblock/)
  assert.equal(existsSync(join(root, ARCHIVE)), false) // архив не создан; snapshot каталоги только обходит
  assert.equal(snapshot(root), before)
})

test('I18 (U18): пустой blockedBy закрытию не мешает', () => {
  const { root, hashes } = closeRepo()
  withBlocked(root, [])
  assert.equal(closed(root, hashes).result, 'ok')
  assertClosed(root, hashes, 1.2)
})

function withB2Closed(root: string): void {
  const state = stateOf(root)
  state.steps.find(step => step.id === 'B2')!.status = 'closed'
  write(root, 'docs/rm/roadmap-state.json', serializeState(state))
}

test('I-last: закрытие последнего шага удаляет роадмап целиком в том же рабочем дереве', () => {
  const { root, hashes } = closeRepo()
  withB2Closed(root)
  const result = closed(root, hashes)
  assert.equal(result.result, 'ok')
  assert.ok(result.removed?.includes('docs/rm/roadmap-state.json'))
  assert.equal(existsSync(join(root, 'docs/rm')), false)
  assert.equal(read(root, `${ARCHIVE}/2026-12-02-KEY-7-b1.md`), PLAN_TEXT) // архив планов остаётся
})

test('I-last: --dry-run ничего не удаляет и показывает удаление роадмапа', () => {
  const { root, hashes } = closeRepo()
  withB2Closed(root)
  const before = snapshot(root)
  const result = closed(root, hashes, 1.2, { dryRun: true })
  assert.equal(result.result, 'ok')
  assert.ok(result.actions.some((action: string) => /Удалить роадмап docs\/rm/.test(action)))
  assert.equal(snapshot(root), before)
})

test('I-last: посторонний файл — роадмап остаётся, шаг закрыт, есть предупреждение', () => {
  const { root, hashes } = closeRepo()
  withB2Closed(root)
  write(root, 'docs/rm/notes.txt', 'x')
  const result = closed(root, hashes)
  assert.equal(result.result, 'ok')
  assert.match(JSON.stringify(result.warnings), /notes\.txt/)
  assert.equal(stepIn(root, 'B1').status, 'closed')
})

test('I-last: не последний шаг роадмап не удаляет', () => {
  const { root, hashes } = closeRepo()
  const result = closed(root, hashes)
  assert.equal(result.result, 'ok')
  assert.equal(result.removed, undefined)
  assert.equal(existsSync(join(root, 'docs/rm/roadmap-state.json')), true)
})

const SPEC = 'docs/rm/steps/b1/2026-12-02-b1-design.md'
const OTHER_SPEC = 'docs/rm/steps/b2/2026-12-02-b2-design.md'

test('I-last: спеки удаляемого роадмапа архивируются, и flow done pr проходит без восстановления файлов', () => {
  const { root } = closeRepo()
  withB2Closed(root)
  realFlowTask(root)
  const result = closeStep(root, 'B1', { roadmap: 'rm', run: processRunner(process.env) })
  assert.equal(result.result, 'ok')
  assert.equal(existsSync(join(root, 'docs/rm')), false)
  for (const [copy, text] of [[`${ARCHIVE}/2026-12-02-b1-design.md`, '# Дизайн\n'], ['tmp/archive/rm/b2/2026-12-02-b2-design.md', '# Дизайн B2\n']]) {
    assert.equal(read(root, copy), text)
    assert.equal(read(root, `${copy}.sha256`).trim(), sha(text))
    assert.ok(result.archive.includes(copy), copy)
  }
  const after = flowDonePr(root, 'KEY-7', { count: 0 })
  assert.equal(after.result, 'ok', after.reason)
})

test('I-last: удалённая спека без верной архивной копии по-прежнему останавливает flow', () => {
  const { root } = closeRepo()
  withB2Closed(root)
  realFlowTask(root)
  assert.equal(closeStep(root, 'B1', { roadmap: 'rm', run: processRunner(process.env) }).result, 'ok')
  write(root, `${ARCHIVE}/2026-12-02-b1-design.md`, 'другое')
  const after = flowDonePr(root, 'KEY-7', { count: 0 })
  assert.equal(after.result, 'blocked')
  assert.match(after.reason ?? '', /spec/)
})

test('I-last: конфликт в архиве спеки — отказ до любых изменений', () => {
  const { root, hashes } = closeRepo()
  withB2Closed(root)
  write(root, 'tmp/archive/rm/b2/2026-12-02-b2-design.md', 'чужая копия')
  const before = snapshot(root)
  const result = closed(root, hashes)
  assert.equal(result.result, 'blocked')
  assert.match(result.reason ?? '', /2026-12-02-b2-design\.md/)
  assert.equal(snapshot(root), before)
  assert.equal(existsSync(join(root, SPEC)) && existsSync(join(root, OTHER_SPEC)), true)
})

test('I-last: локальный план другого шага архивируется и не мешает удалить роадмап', () => {
  const { root, hashes } = closeRepo()
  withB2Closed(root)
  write(root, 'docs/rm/steps/b2/2026-12-02-b2.md', 'план B2')
  const result = closed(root, hashes)
  assert.equal(result.result, 'ok')
  assert.equal(existsSync(join(root, 'docs/rm')), false)
  assert.equal(read(root, 'tmp/archive/rm/b2/2026-12-02-b2.md'), 'план B2')
})
