import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '../cli/run.mts'
import { tempRoot } from './support.mts'
import { gitRepo, put, statusline } from './statusline-support.mts'
import type { Result } from './statusline-support.mts'

const CLI = fileURLToPath(new URL('../cli/main.mts', import.meta.url))

function expectLine(result: Result, line: string): void {
  assert.deepEqual(result, { out: line, err: '', code: 0 })
}

test('U1: открытая задача на spec с двумя закрытыми стадиями', () => {
  const root = gitRepo()
  put(root, 'A1', { done: 1, skipped: 1 })

  expectLine(statusline(root), 'A1 spec 2/11')
})

test('U2: skipped считается закрытой стадией наравне с done', () => {
  const root = gitRepo()
  put(root, 'A1', { done: 3, skipped: 1 })

  expectLine(statusline(root), 'A1 plan 4/11')
})

test('U3: маршрут quick берёт длину своего списка стадий', () => {
  const root = gitRepo()
  put(root, 'Q1', { type: 'quick', done: 2 })

  expectLine(statusline(root), 'Q1 implement 2/8')
})

test('U4: маршрут bug берёт длину своего списка стадий', () => {
  const root = gitRepo()
  put(root, 'D1', { type: 'bug', done: 2 })

  expectLine(statusline(root), 'D1 diagnosis 2/11')
})

test('U5: завершённая задача с --task печатает галочку', () => {
  const root = gitRepo()
  put(root, 'A1', { done: 11 })

  expectLine(statusline(root, '--task', 'A1'), 'A1 ✓ 11/11')
})

test('U5а: завершённая задача при наличии открытой', () => {
  const root = gitRepo()
  put(root, 'A1', { done: 11 })
  put(root, 'B1', { done: 4 })

  expectLine(statusline(root), 'B1 plan 4/11')
  expectLine(statusline(root, '--task', 'A1'), 'A1 ✓ 11/11')
})

test('U6: только завершённые задачи без --task дают пустой вывод', () => {
  const root = gitRepo()
  put(root, 'A1', { done: 11 })

  expectLine(statusline(root), '')
})

test('U7: несколько открытых задач идут по возрастанию id через разделитель', () => {
  const root = gitRepo()
  put(root, 'B1', { done: 4 })
  put(root, 'A1', { done: 2 })

  expectLine(statusline(root), 'A1 spec 2/11 · B1 plan 4/11')
})

test('U8: --task оставляет одну задачу из нескольких', () => {
  const root = gitRepo()
  put(root, 'A1', { done: 2 })
  put(root, 'B1', { done: 4 })

  expectLine(statusline(root, '--task', 'B1'), 'B1 plan 4/11')
})

test('U9: --task на несуществующую задачу даёт пустой вывод', () => {
  const root = gitRepo()
  put(root, 'A1', { done: 2 })

  expectLine(statusline(root, '--task', 'ZZ'), '')
})

test('U10: нет репозитория, нет tmp/flow, нет задач', () => {
  const outside = tempRoot()
  const withoutState = gitRepo()
  const empty = gitRepo()
  mkdirSync(join(empty, 'tmp', 'flow'), { recursive: true })

  for (const cwd of [outside, withoutState, empty]) expectLine(statusline(cwd), '')
})

test('U12: --task на повреждённую задачу даёт пустой вывод', () => {
  const root = gitRepo()
  mkdirSync(join(root, 'tmp', 'flow'), { recursive: true })
  writeFileSync(join(root, 'tmp', 'flow', 'B1.json'), '{повреждён')

  expectLine(statusline(root, '--task', 'B1'), '')
})

test('E1: контракт процесса — без цвета, без перевода строки, stderr пуст', () => {
  const root = gitRepo()
  put(root, 'F1', { done: 2 })

  const result = spawnSync(process.execPath, [CLI, 'statusline'], { cwd: root, env: { ...process.env, KIT_ACTIVITY_DIR: join(root, 'activity') }, encoding: 'utf8' })

  assert.equal(result.stdout, 'F1 spec 2/11')
  assert.equal(result.stderr, '')
  assert.equal(result.status, 0)
  assert.equal(/\x1b|\n/.test(result.stdout), false)
})

test('U11: повреждённая задача не скрывает исправные', () => {
  const root = gitRepo()
  put(root, 'A1', { done: 2 })
  writeFileSync(join(root, 'tmp', 'flow', 'B1.json'), '{повреждён')

  expectLine(statusline(root), 'A1 spec 2/11')
})

test('U13: лишний аргумент и неизвестный флаг дают пустой вывод', () => {
  const root = gitRepo()
  put(root, 'A1', { done: 2 })

  expectLine(statusline(root, 'extra'), '')
  expectLine(statusline(root, '--unknown'), '')
})

test('U18: «Неизвестная команда» перечисляет statusline', () => {
  let out = ''

  const code = run(['nope'], { cwd: tempRoot(), out: text => { out += text } })

  assert.equal(code, 1)
  assert.match(JSON.parse(out).reason, /statusline/)
})
