import assert from 'node:assert/strict'
import test from 'node:test'
import { cli, exists, freePort, listen, PLAN, project, read, RUN, serverCommand, write } from './support.mts'

const STATE = 'tmp/test-run-state.json'

const withPlan = (testing: object): string => {
  const root = project(testing)
  write(root, PLAN, '# Тест-план\n')
  return root
}

const start = (root: string, ...extra: string[]) => cli(root, 'start', '--plan', PLAN, '--run', RUN, '--timeout', '15', ...extra)
const state = (root: string) => JSON.parse(read(root, STATE))

const free = async (port: number): Promise<boolean> => {
  try {
    await (await listen(port)).close()
    return true
  } catch {
    return false
  }
}

test('start запускает приложение, stop гасит всю группу процессов', async () => {
  const port = await freePort()
  const root = withPlan({ apps: [{ name: 'api', start: serverCommand(port), ready: { port } }] })

  const started = await start(root)
  const entry = state(root).apps[0]
  const stopped = await cli(root, 'stop')

  assert.equal(started.code, 0)
  assert.equal(entry.owned, true)
  assert.equal(entry.pid, entry.pgid)
  assert.deepEqual(entry.ports, [port])
  assert.equal(entry.log, 'tmp/logs/api.log')
  assert.equal(state(root).reportPath, 'tmp/reports/2026-12-08-feature-test-report.md')
  assert.equal(stopped.code, 0)
  assert.deepEqual(stopped.body.stopped, ['api'])
  assert.equal(await free(port), true)
})

test('готовность по строке лога и повторный start без второго запуска', async () => {
  const port = await freePort()
  const root = withPlan({ apps: [{ name: 'bot', start: serverCommand(port), ready: { log: 'ready line' } }] })

  await start(root)
  const first = state(root).apps[0].pid
  const again = await start(root)
  const second = state(root).apps[0].pid
  await cli(root, 'stop')

  assert.equal(again.code, 0)
  assert.equal(second, first)
})

test('уже отвечающее приложение остаётся чужим', async () => {
  const foreign = await listen()
  const root = withPlan({ apps: [{ name: 'api', start: 'exit 1', ready: { port: foreign.port } }] })

  const started = await start(root)
  const stopped = await cli(root, 'stop')

  assert.equal(started.code, 0)
  assert.equal(state(root).apps[0].owned, false)
  assert.deepEqual(stopped.body.stopped, [])
  assert.equal(await free(foreign.port), false)
  await foreign.close()
})

test('без ready ничего не запускается, --ready это закрывает', async () => {
  const port = await freePort()
  const root = withPlan({ apps: [{ name: 'a', start: 'touch ran', ready: { log: 'x' } }, { name: 'b', start: serverCommand(port) }] })

  const asked = await start(root)

  assert.equal(asked.code, 2)
  assert.equal(asked.body.result, 'needs-input')
  assert.deepEqual(asked.body.apps, ['b'])
  assert.equal(exists(root, 'ran'), false)
  assert.equal(exists(root, STATE), false)

  write(root, '.claude/dev-conventions.json', JSON.stringify({ testing: { apps: [{ name: 'b', start: serverCommand(port) }] } }))
  assert.equal((await start(root, '--ready', `b=port:${port}`)).code, 0)
  await cli(root, 'stop')
})

test('таймаут готовности останавливает запущенное и отдаёт хвост лога', async () => {
  const port = await freePort()
  const root = withPlan({ apps: [
    { name: 'api', start: serverCommand(port), ready: { port } },
    { name: 'slow', start: 'echo boom; sleep 30', ready: { log: 'never' } },
  ] })

  const { code, body } = await cli(root, 'start', '--plan', PLAN, '--run', RUN, '--timeout', '3')

  assert.equal(code, 1)
  assert.equal(body.app, 'slow')
  assert.match(body.logTail, /boom/)
  assert.equal(await free(port), true)
})

test('упавший процесс не ждёт таймаута', async () => {
  const root = withPlan({ apps: [{ name: 'api', start: 'echo crashed; exit 3', ready: { log: 'never' } }] })
  const before = Date.now()

  const { code, body } = await cli(root, 'start', '--plan', PLAN, '--run', RUN, '--timeout', '60')

  assert.equal(code, 1)
  assert.match(body.logTail, /crashed/)
  assert.ok(Date.now() - before < 20_000)
})

test('start отклоняет план вне разрешённых мест', async () => {
  const root = project({ apps: [] })
  write(root, 'src/x-test-plan.md', 'x')

  assert.equal((await cli(root, 'start', '--plan', 'src/x-test-plan.md')).code, 2)
  assert.equal((await cli(root, 'start', '--plan', PLAN)).code, 2)
})

test('некорректный URL готовности отклоняется до запуска приложений', async () => {
  const root = withPlan({ apps: [{ name: 'api', start: 'touch ran', ready: { url: 'invalid' } }] })

  assert.equal((await start(root)).code, 2)
  assert.equal(exists(root, STATE), false)
  assert.equal(exists(root, 'tmp/logs/api.log'), false)
})

test('другой прогон не подменяет план и артефакты живого прогона', async () => {
  const root = withPlan({ apps: [{ name: 'api', start: 'echo ready; sleep 30', ready: { log: 'ready' } }] })
  const otherPlan = 'tmp/test-plans/other-test-plan.md'
  write(root, otherPlan, '# Другой план\n')
  await start(root)
  const original = state(root)
  const other = await cli(root, 'start', '--plan', otherPlan, '--run', '2026-12-08-1201')
  const after = state(root)
  await cli(root, 'stop')

  assert.equal(other.code, 2)
  assert.deepEqual(after, original)
})

test('параллельная команда не перезаписывает состояние запуска', async () => {
  const root = withPlan({ apps: [{ name: 'api', start: 'sleep 1; echo ready; sleep 30', ready: { log: 'ready' } }] })
  const first = start(root)
  const concurrent = await cli(root, 'stop')
  const started = await first
  await cli(root, 'stop')

  assert.equal(concurrent.code, 2)
  assert.equal(started.code, 0)
})

test('живой процесс из старого состояния обнаруживается без отправки сигнала', async () => {
  const root = withPlan({ infraCheck: 'true', apps: [{ name: 'api', start: 'echo ready; sleep 30', ready: { log: 'ready' } }] })
  await start(root)
  const original = state(root)
  const { started, ...legacyApp } = original.apps[0]
  write(root, STATE, JSON.stringify({ startedAt: original.startedAt, apps: [legacyApp] }))

  const preflight = await cli(root, 'preflight')
  const stopped = await cli(root, 'stop')
  write(root, STATE, JSON.stringify(original))
  await cli(root, 'stop')

  assert.equal(preflight.code, 2)
  assert.equal(stopped.code, 2)
})

test('stop не трогает процесс, который занял pid после прошлого прогона', async () => {
  const port = await freePort()
  const root = withPlan({ apps: [{ name: 'api', start: serverCommand(port), ready: { port } }] })
  await start(root)
  const original = state(root)
  write(root, STATE, JSON.stringify({ ...original, apps: [{ ...original.apps[0], started: 'Mon Jan  1 00:00:00 2001', ports: [] }] }))

  const reused = await cli(root, 'stop')
  const stillBusy = !(await free(port))
  write(root, STATE, JSON.stringify(original))
  await cli(root, 'stop')

  assert.deepEqual(reused.body.stopped, [])
  assert.equal(stillBusy, true)
})

test('занятый после остановки порт даёт код 1', async () => {
  const port = await freePort()
  const foreign = await listen()
  const root = withPlan({ apps: [{ name: 'api', start: serverCommand(port), ready: { port } }] })
  await start(root)
  const current = state(root)
  write(root, STATE, JSON.stringify({ ...current, apps: [{ ...current.apps[0], ports: [foreign.port] }] }))

  const { code, body } = await cli(root, 'stop')
  await foreign.close()

  assert.equal(code, 1)
  assert.equal(body.busy[0].port, foreign.port)
})

test('preflight предлагает остановить живые процессы прошлого прогона', async () => {
  const port = await freePort()
  const root = withPlan({ infraCheck: 'true', apps: [{ name: 'api', start: serverCommand(port), ready: { port } }] })
  await start(root)

  const { code, body } = await cli(root, 'preflight')
  await cli(root, 'stop')

  assert.equal(code, 2)
  assert.equal(body.result, 'needs-input')
  assert.deepEqual(body.apps, ['api'])
})
