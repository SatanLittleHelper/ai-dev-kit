import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { run } from '../cli/run.mts'
import { closeStage, getStatus, skipStage } from '../src/flow.mts'
import { timeOf } from '../src/time.mts'
import { begin, closeThrough, docPath, initTestRepository, readStateFile, tempRoot } from './support.mts'

const T = (hm: string): string => `2026-12-01T${hm}:00.000Z`
type Row = [string, string, string?]

function setHistory(root: string, id: string, rows: Row[] | undefined, extra: object = {}): void {
  const file = join(root, 'tmp', 'flow', `${id}.json`)
  const state = JSON.parse(readFileSync(file, 'utf8'))
  const history = rows?.map(([event, hm, stage]) => ({ event, at: T(hm), ...(stage ? { stage } : {}) }))
  writeFileSync(file, JSON.stringify({ ...state, history, ...extra }))
}

const timed = (root: string, id: string, rows: Row[], extra: object = {}): void => { begin(root, id); setHistory(root, id, rows, extra) }
type TimeAnswer = {
  result: string
  kind?: string
  hours?: number
  days?: number
  gapHours?: number
  approximate?: boolean
  intervals?: { counted: number; skipped: number }
  task: { found: boolean; closeReady?: boolean; documents: Record<string, { hash: string }> }
}
const query = (root: string, options: Partial<Parameters<typeof timeOf>[0]>): TimeAnswer =>
  timeOf({ root, ...options }) as unknown as TimeAnswer
const cli = (root: string, ...argv: string[]) => { let text = ''; const code = run(argv, { cwd: root, out: chunk => { text += chunk } }); return { code, json: JSON.parse(text) } }

test('U7: сумма интервалов и перевод в дни', () => {
  const root = tempRoot()
  timed(root, 'B1', [['start', '10:00'], ['done', '11:00'], ['done', '12:30']])

  const result = query(root, { id: 'B1' })


  assert.deepEqual([result.result, result.hours, result.days, result.gapHours, result.approximate], ['ok', 2.5, 0.4, 3, true])
  assert.deepEqual(result.intervals, { counted: 2, skipped: 0 })
})

test('U8: пауза длиннее порога пропускается, ровно на пороге входит; флаг gap учитывается', () => {
  const root = tempRoot()
  timed(root, 'B1', [['start', '10:00'], ['done', '13:00'], ['done', '16:01']])

  const byDefault = query(root, { id: 'B1' })
  const wide = query(root, { id: 'B1', gapHours: 5 })

  assert.deepEqual([byDefault.intervals, byDefault.gapHours], [{ counted: 1, skipped: 1 }, 3])
  assert.deepEqual([wide.intervals, wide.gapHours], [{ counted: 2, skipped: 0 }, 5])
})

test('U9: конец отсчёта — последняя метка, результат не зависит от «сейчас»', () => {
  const root = tempRoot()
  timed(root, 'B1', [['start', '10:00'], ['done', '11:00']])

  const real = Date.now
  try {
    Date.now = () => Date.parse('2026-12-01T11:30:00Z')
    const first = query(root, { id: 'B1' })
    Date.now = () => Date.parse('2026-12-03T11:30:00Z')
    assert.deepEqual(query(root, { id: 'B1' }), first)
    assert.deepEqual([first.hours, first.days, first.intervals], [1, 0.2, { counted: 1, skipped: 0 }])
  } finally {
    Date.now = real
  }
})

test('U10: работа до restart входит в факт', () => {
  const root = tempRoot()
  timed(root, 'B1', [['start', '10:00'], ['done', '11:00'], ['restart', '11:30'], ['done', '12:30']])

  assert.equal(query(root, { id: 'B1' }).hours, 2.5)
})

test('U11: малое ненулевое время округляется до 0.1д', () => {
  const root = tempRoot()
  timed(root, 'B1', [['start', '10:00'], ['done', '10:10']])

  assert.equal(query(root, { id: 'B1' }).days, 0.1)
})

test('U12: причины отказа различаются полем kind', () => {
  const root = tempRoot()
  for (const id of ['S1', 'S2']) timed(root, id, [['start', '10:00'], ['done', '11:00']], { stepDir: 'docs/x/steps/s' })
  begin(root, 'NOH'); setHistory(root, 'NOH', undefined)
  timed(root, 'NOS', [['done', '10:00'], ['done', '11:00']])
  timed(root, 'LONG', [['start', '10:00'], ['done', '20:00']])
  timed(root, 'ZERO', [['start', '10:00'], ['done', '10:00']])
  begin(root, 'BADDATE')
  writeFileSync(join(root, 'tmp', 'flow', 'BADDATE.json'), JSON.stringify({ ...readStateFile(root, 'BADDATE'), history: [{ event: 'start', at: 'не дата' }, { event: 'done', at: T('11:00') }] }))
  timed(root, 'DESC', [['start', '12:00'], ['done', '11:00']])

  const kind = (over: object) => query(root, over).kind
  assert.equal(kind({ id: 'MISSING' }), 'not-found')
  assert.equal(kind({ stepDir: 'docs/none/steps/x' }), 'not-found')
  assert.equal(kind({ stepDir: 'docs/x/steps/s' }), 'ambiguous')
  for (const id of ['NOH', 'NOS', 'LONG', 'ZERO']) assert.equal(kind({ id }), 'no-data', id)
  for (const id of ['BADDATE', 'DESC']) assert.equal(kind({ id }), 'error', id)
  assert.equal(query(root, { id: 'NOH' }).result, 'blocked')

  const broken = tempRoot() // повреждённый JSON — в отдельном корне: listStates разбирает все файлы
  begin(broken, 'BAD')
  writeFileSync(join(broken, 'tmp', 'flow', 'BAD.json'), '{')
  assert.equal(query(broken, { id: 'BAD' }).kind, 'error')
  assert.equal(query(broken, { stepDir: 'docs/x/steps/s' }).kind, 'error')
})

test('U13: неверные аргументы отклоняются через CLI', () => {
  const root = tempRoot()
  initTestRepository(root) // CLI требует git-репозиторий, иначе отказ «Не git-репозиторий» ложно зеленит проверку
  timed(root, 'B1', [['start', '10:00'], ['done', '11:00']])

  for (const argv of [['time', '--task', 'B1', '--gap', '0'], ['time', '--task', 'B1', '--gap', '-1'], ['time', '--task', 'B1', '--gap', 'abc'], ['time'], ['time', '--task', 'B1', '--step-dir', 'docs/x']]) {
    const answer = cli(root, ...argv)
    assert.equal(answer.json.result, 'blocked', argv.join(' '))
    assert.equal(answer.code, 1)
  }
  const accepted = cli(root, 'time', '--task', 'B1', '--gap', '5')
  assert.deepEqual([accepted.json.result, accepted.json.gapHours], ['ok', 5])
  assert.match(cli(root, 'time', '--task', 'B1', '--gap', '0').json.reason, /--gap/)
  assert.match(cli(root, 'time', '--task', 'B1', '--step-dir', 'docs/x').json.reason, /ровно один/)
})

test('U14: flow time только читает оба состояния, в том числе при дрейфе', () => {
  const root = tempRoot()
  initTestRepository(root)
  begin(root, 'D')
  setHistory(root, 'D', [['start', '10:00'], ['done', '11:00']], { stepDir: 'docs/x/steps/s' })
  closeThrough(root, 'D', 'spec')
  writeFileSync(docPath(root, 'spec'), 'правка после согласования')
  getStatus({ root, id: 'D' })
  assert.ok(readStateFile(root, 'D').drift?.length, 'дрейф записан до проверки')
  const roadmapState = join(root, 'docs', 'x', 'roadmap-state.json')
  mkdirSync(join(root, 'docs', 'x'), { recursive: true })
  writeFileSync(roadmapState, '{"steps":[]}')
  const files = [join(root, 'tmp', 'flow', 'D.json'), roadmapState]
  const before = files.map(file => readFileSync(file, 'utf8'))

  const answer = cli(root, 'time', '--step-dir', 'docs/x/steps/s')

  assert.equal(answer.json.result, 'ok') // команда реально отработала: нашла задачу D и посчитала время
  assert.equal(answer.json.task.id, 'D')
  assert.deepEqual(files.map(file => readFileSync(file, 'utf8')), before)
})

test('U15: closeReady по состоянию задачи и документы-доказательства', () => {
  const ready = (prepare: (root: string) => void) => {
    const root = tempRoot()
    begin(root, 'R')
    prepare(root)
    setHistory(root, 'R', [['start', '10:00'], ['done', '11:00']])
    return query(root, { id: 'R' })
  }
  const reviewDone = (root: string) => { closeThrough(root, 'R', 'local-test'); closeStage({ root, id: 'R', stage: 'review', evidence: 'ревью' }) }

  assert.equal(ready(reviewDone).task?.closeReady, true)
  assert.equal(ready(root => { closeThrough(root, 'R', 'local-test'); skipStage({ root, id: 'R', stage: 'review', reason: 'пропуск' }) }).task.closeReady, false)
  assert.equal(ready(root => { reviewDone(root); writeFileSync(docPath(root, 'spec'), 'правка') }).task.closeReady, false)
  assert.equal(ready(root => { reviewDone(root); rmSync(docPath(root, 'spec')) }).task.closeReady, false)
  assert.equal(ready(root => { closeThrough(root, 'R', 'review'); }).task.closeReady, true) // контроль: обычный путь
  const plainSkip = tempRoot() // спека пропущена обычной причиной (не approved:) — документа нет
  begin(plainSkip, 'R')
  skipStage({ root: plainSkip, id: 'R', stage: 'spec', reason: 'без спеки' })
  closeThrough(plainSkip, 'R', 'review')
  setHistory(plainSkip, 'R', [['start', '10:00'], ['done', '11:00']])
  assert.equal(query(plainSkip, { id: 'R' }).task.closeReady, false)
  assert.equal(ready(root => { reviewDone(root); rmSync(docPath(root, 'plan')) }).task.closeReady, true)
  assert.equal(ready(root => { reviewDone(root); rmSync(docPath(root, 'test-plan')) }).task.closeReady, true)

  const complete = ready(reviewDone)
  assert.deepEqual(Object.keys(complete.task.documents).sort(), ['plan', 'spec', 'testPlan'])
  assert.match(complete.task.documents.plan.hash, /^[0-9a-f]{64}$/)

  // старая задача: документы согласованы и review закрыт, а поле history отсутствует
  const legacy = tempRoot()
  begin(legacy, 'OLD')
  closeThrough(legacy, 'OLD', 'local-test')
  closeStage({ root: legacy, id: 'OLD', stage: 'review', evidence: 'ревью' })
  setHistory(legacy, 'OLD', undefined)
  const old = query(legacy, { id: 'OLD' })
  assert.deepEqual([old.result, old.kind, old.task.found, old.task.closeReady], ['blocked', 'no-data', true, true])
  assert.ok(old.task.documents.spec)
  rmSync(docPath(legacy, 'spec')) // доказательство спеки исчезло — готовности нет и без истории
  assert.equal(query(legacy, { id: 'OLD' }).task.closeReady, false)
})
