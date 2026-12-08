import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { bareProject, fakeRunner, project } from './doctor-support.mts'
import type { InstallContext } from '../src/install/install.mts'

const silent: InstallContext = {
  tty: false,
  prompt: () => {
    throw new Error('без терминала вопрос задавать нельзя')
  },
}

describe('формат вывода install/status', () => {
  test('U32 install без --text — JSON с полем result и сводкой шагов', () => {
    const root = bareProject()
    const r = dispatch(['install', '--agents', 'claude'], root, fakeRunner(root), silent)
    assert.equal(r.code, 0, r.stdout)
    const report = JSON.parse(r.stdout)
    assert.equal(report.result, 'ok')
    assert.ok(Array.isArray(report.steps) && report.steps.length > 0)
    for (const field of ['created', 'changed', 'unchanged']) {
      assert.ok(Array.isArray(report.files[field]), field)
    }
  })

  test('U33 install --text — сводка created/changed/unchanged по шагам и файлам без JSON-разметки', () => {
    const root = bareProject()
    const r = dispatch(['install', '--agents', 'claude', '--text'], root, fakeRunner(root), silent)
    assert.equal(r.code, 0, r.stdout)
    assert.equal(r.stdout.includes('{'), false, 'вывод не должен быть JSON')
    assert.match(r.stdout, /результат: ok/)
    assert.match(r.stdout, /apply: ok/)
    assert.match(r.stdout, /создано/)
    assert.match(r.stdout, /\.claude\/settings\.json/)
  })

  test('U34 status без --text — JSON с result и списком компонентов', () => {
    const root = project()
    const r = dispatch(['status'], root, fakeRunner(root))
    assert.equal(r.code, 0, r.stdout)
    const report = JSON.parse(r.stdout)
    assert.equal(report.result, 'ok')
    assert.ok(Array.isArray(report.components) && report.components.length > 0)
  })

  test('U35 status --text — инвентарь компонентов без JSON-разметки', () => {
    const root = project()
    const r = dispatch(['status', '--text'], root, fakeRunner(root))
    assert.equal(r.code, 0, r.stdout)
    assert.equal(r.stdout.includes('{'), false, 'вывод не должен быть JSON')
    assert.match(r.stdout, /claude:written:marketplace/)
  })
})
