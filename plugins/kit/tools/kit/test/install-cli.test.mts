import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { parseArgs } from '../cli/args.mts'
import { dispatch } from '../cli/run.mts'
import { makeRepo, REPO_ROOT } from './fixtures.mts'
import { fakeRunner, project } from './doctor-support.mts'
import { update, project as updateProject } from './update-support.mts'

const TREE = /install[\s\S]*status[\s\S]*doctor[\s\S]*update[\s\S]*adapters[\s\S]*registry validate[\s\S]*generate/

describe('kit help/args', () => {
  test('U1 вызов без команды даёт ветку help', () => {
    const p = parseArgs([])
    assert.ok(p.ok && p.command === 'help')
  })
  test('U2 --help и -h парсятся одинаково', () => {
    assert.deepEqual(parseArgs(['--help']), parseArgs(['-h']))
  })
  test('U3 неизвестная команда — ошибка с деревом', () => {
    const bad = parseArgs(['nope'])
    assert.ok(!bad.ok)
    assert.match(!bad.ok ? bad.message : '', TREE)
  })
  test('U4 неизвестный флаг называет флаг', () => {
    const bad = parseArgs(['status', '--wat'])
    assert.ok(!bad.ok)
    assert.match(!bad.ok ? bad.message : '', /--wat/)
  })
  test('U6 install принимает --text/--agents и отвергает --repo-root отдельным сообщением', () => {
    assert.ok(parseArgs(['install', '--text', '--agents', 'claude']).ok)
    const bad = parseArgs(['install', '--repo-root', '/x'])
    assert.ok(!bad.ok)
    assert.match(!bad.ok ? bad.message : '', /repo-root.*install|install.*repo-root/i)
  })
  test('U7 status принимает --agents/--text и отвергает --repo-root', () => {
    assert.ok(parseArgs(['status', '--agents', 'codex']).ok)
    assert.ok(!parseArgs(['status', '--repo-root', '/x']).ok)
  })

  test('U1/U2 dispatch без команды и с --help/-h: код 0 и дерево в stdout', () => {
    const plain = dispatch([], process.cwd())
    assert.equal(plain.code, 0)
    assert.match(plain.stdout, TREE)
    assert.equal(plain.stdout, dispatch(['--help'], process.cwd()).stdout)
    assert.equal(plain.stdout, dispatch(['-h'], process.cwd()).stdout)
  })

  test('U3/U4 dispatch: неверная команда и неизвестный флаг — код 2 и дерево в stderr', () => {
    const bad = dispatch(['nope'], process.cwd())
    assert.equal(bad.code, 2)
    assert.match(bad.stderr, TREE)
    const flag = dispatch(['status', '--wat'], process.cwd())
    assert.equal(flag.code, 2)
    assert.match(flag.stderr, /--wat/)
    assert.match(flag.stderr, TREE)
  })

  test('install/status диспатчатся в свои команды (отчёт с result, а не разбор)', () => {
    const root = project()
    const ctx = { tty: false, prompt: () => { throw new Error('вопрос не ожидаем') } } as const
    const installResult = dispatch(['install'], root, fakeRunner(root), ctx)
    assert.equal(installResult.code, 2)
    assert.equal(installResult.stdout.includes('usage'), false, 'install обязан дойти до команды, а не до разбора')
    assert.ok(JSON.parse(installResult.stdout).result)
    const statusResult = dispatch(['status'], root, fakeRunner(root))
    assert.equal(statusResult.code, 0, statusResult.stdout)
    assert.equal(statusResult.stdout.includes('usage'), false)
    assert.ok(JSON.parse(statusResult.stdout).result)
  })

  test('U5 прежние команды сохраняют форматы эталона до C2', () => {
    const root = makeRepo()
    const registry = dispatch(['registry', 'validate', '--repo-root', root], root)
    assert.equal(registry.code, 0)
    assert.deepEqual(Object.keys(JSON.parse(registry.stdout)), ['ok', 'code', 'findings'])
    const registryText = dispatch(['registry', 'validate', '--repo-root', root, '--text'], root)
    assert.match(registryText.stdout, /^паритет: расхождений нет$/m)

    const adapters = dispatch(['adapters', '--repo-root', REPO_ROOT], REPO_ROOT)
    assert.equal(adapters.code, 0)
    assert.ok(Array.isArray(JSON.parse(adapters.stdout)))

    const generate = dispatch(['generate', '--check', '--repo-root', REPO_ROOT], REPO_ROOT)
    assert.deepEqual(Object.keys(JSON.parse(generate.stdout)), ['ok', 'code', 'findings'])

    const docRoot = project()
    const doctor = dispatch(['doctor'], docRoot, fakeRunner(docRoot))
    assert.deepEqual(Object.keys(JSON.parse(doctor.stdout)), ['result', 'agents', 'agentsFrom', 'checks', 'summary'])

    const upd = update(updateProject())
    assert.equal(upd.code, 2)
    assert.equal(upd.report().result, 'needs-input')
    assert.deepEqual(Object.keys(upd.report()), ['result', 'steps', 'addedPlugins', 'changedFiles', 'restartRequired', 'question', 'agents'])
  })
})
