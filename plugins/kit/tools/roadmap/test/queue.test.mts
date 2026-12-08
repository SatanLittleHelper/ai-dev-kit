import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { run } from '../cli/run.mts'
import { read, tempRepo, write } from './support.mts'

const STATE = 'tmp/reports/batch-plan-queue.json'
const LEGACY = 'tmp/reports/batch-plan-queue.md'

const roadmap = (...lines: string[]): string => ['# Фича', '', '## Задачи', '', ...lines, ''].join('\n')

function repo(...lines: string[]): string {
  const root = tempRepo()
  write(root, 'docs/feat/feat-roadmap.md', roadmap(...(lines.length ? lines : ['- [ ] A1 первый', '- [x] A2 сделан', '- [ ] A3 третий'])))
  return root
}

function queue(root: string, ...args: string[]): { code: number; body: any } {
  let out = ''
  const code = run(['queue', ...args], { cwd: root, out: text => { out += text } })
  return { code, body: JSON.parse(out) }
}

const ready = (root: string, id: string) =>
  queue(root, 'set', id, '--status', 'ready-for-validation', '--draft', `tmp/drafts/${id}.md`, '--target', `docs/feat/${id}.md`)

const statuses = (root: string) => JSON.parse(read(root, STATE)).tasks.map((task: any) => `${task.id}:${task.status}`)

test('U30 очередь из роадмапа берёт только открытые шаги', () => {
  const root = repo()
  assert.equal(queue(root, 'init', 'feat').code, 0)
  assert.deepEqual(statuses(root), ['A1:queued', 'A3:queued'])
})

test('U31 недопустимый переход отклоняется и не меняет состояние', () => {
  const root = repo()
  queue(root, 'init', 'feat')
  const before = read(root, STATE)
  const { code, body } = queue(root, 'set', 'A1', '--status', 'validated')
  assert.equal(code, 1)
  assert.equal(body.result, 'blocked')
  assert.equal(read(root, STATE), before)
})

test('U32 открытый вопрос держит задачу в drafted до ответа', () => {
  const root = repo()
  queue(root, 'init', 'feat')
  queue(root, 'set', 'A1', '--status', 'drafted')
  assert.equal(queue(root, 'ask', 'A1', '--question', 'Где хранить?', '--assumption', 'в файле').code, 0)

  assert.equal(ready(root, 'A1').body.result, 'blocked')
  assert.equal(statuses(root)[0], 'A1:drafted')

  assert.equal(queue(root, 'answer', '1', '--answer', 'в файле').code, 0)
  assert.equal(ready(root, 'A1').code, 0)
  assert.equal(statuses(root)[0], 'A1:ready-for-validation')
})

test('U33 blocked требует причины и возвращается в queued', () => {
  const root = repo()
  queue(root, 'init', 'feat')
  assert.equal(queue(root, 'set', 'A1', '--status', 'blocked').body.result, 'blocked')
  assert.equal(statuses(root)[0], 'A1:queued')
  assert.equal(queue(root, 'set', 'A1', '--status', 'blocked', '--reason', 'нет решения').code, 0)
  assert.equal(statuses(root)[0], 'A1:blocked')
  assert.equal(queue(root, 'set', 'A1', '--status', 'queued').code, 0)
  assert.equal(statuses(root)[0], 'A1:queued')
})

test('U34 next отдаёт не больше трёх готовых по порядку очереди', () => {
  const ids = ['B1', 'B2', 'B3', 'B4', 'B5']
  const root = repo(...ids.map(id => `- [ ] ${id} шаг`))
  queue(root, 'init', 'feat')
  for (const id of [...ids].reverse()) ready(root, id)
  assert.deepEqual(queue(root, 'next').body.batch.map((task: any) => task.id), ['B1', 'B2', 'B3'])
})

test('U35 новый шаг при возобновлении спрашивается и без решения не добавляется', () => {
  const root = repo()
  queue(root, 'init', 'feat')
  write(root, 'docs/feat/feat-roadmap.md', roadmap('- [ ] A1 первый', '- [ ] A3 третий', '- [ ] A4 новый'))
  const before = read(root, STATE)

  const { code, body } = queue(root, 'init', 'feat')

  assert.equal(code, 2)
  assert.deepEqual(body.options, ['add', 'skip'])
  assert.equal(read(root, STATE), before)
  assert.equal(queue(root, 'init', 'feat', '--new-steps', 'skip').code, 0)
  assert.equal(read(root, STATE), before)
  assert.equal(queue(root, 'init', 'feat', '--new-steps', 'add').code, 0)
  assert.deepEqual(statuses(root), ['A1:queued', 'A3:queued', 'A4:queued'])
})

test('U36 чужая незавершённая очередь и старый формат не перетираются', () => {
  const root = repo()
  queue(root, 'init', 'feat')
  const before = read(root, STATE)
  assert.equal(queue(root, 'init', '--list', 'X1,X2').code, 2)
  assert.equal(read(root, STATE), before)

  const old = repo()
  write(old, LEGACY, 'старая очередь')
  assert.equal(queue(old, 'init', 'feat').body.result, 'needs-input')
  assert.equal(read(old, LEGACY), 'старая очередь')
  assert.equal(existsSync(join(old, STATE)), false)
  assert.equal(queue(old, 'init', 'feat', '--replace').code, 0)
  assert.equal(read(old, `${LEGACY}.old`), 'старая очередь')
})

test('U37 после последнего согласования состояние удаляется', () => {
  const root = repo('- [ ] A1 один')
  queue(root, 'init', 'feat')
  ready(root, 'A1')
  const { body } = queue(root, 'set', 'A1', '--status', 'validated')
  assert.equal(body.finished, true)
  assert.equal(existsSync(join(root, STATE)), false)
})

test('U38 повреждённое состояние не перезаписывается', () => {
  const root = repo()
  write(root, STATE, '{сломано')
  for (const args of [['init', 'feat'], ['init', 'feat', '--replace'], ['status'], ['next']]) {
    const { code, body } = queue(root, ...args)
    assert.equal(code, 1)
    assert.match(body.reason, /batch-plan-queue\.json/)
  }
  assert.equal(read(root, STATE), '{сломано')
})

test('шаг, закрытый в роадмапе, назван при возобновлении и убирается drop', () => {
  const root = repo()
  queue(root, 'init', 'feat')
  ready(root, 'A1')
  queue(root, 'set', 'A1', '--status', 'validated')
  write(root, 'docs/feat/feat-roadmap.md', roadmap('- [x] A1 первый', '- [x] A3 третий'))

  assert.deepEqual(queue(root, 'init', 'feat').body.stale, ['A3'])
  assert.equal(queue(root, 'drop', 'A3').body.finished, true)
  assert.equal(existsSync(join(root, STATE)), false)
})

test('status сообщает об очереди старого формата', () => {
  const root = repo()
  write(root, LEGACY, 'старая очередь')
  assert.match(queue(root, 'status').body.reason, /batch-plan-queue\.md/)
})

test('новые шаги получают режим очереди', () => {
  const root = repo()
  queue(root, 'init', 'feat', '--mode', 'design-only')
  write(root, 'docs/feat/feat-roadmap.md', roadmap('- [ ] A1 первый', '- [ ] A3 третий', '- [ ] A4 новый'))
  const { body } = queue(root, 'init', 'feat', '--new-steps', 'add')
  assert.equal(body.queue.tasks.at(-1).mode, 'design-only')
})
