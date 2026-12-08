import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  alive, artifactStat, blocked, failed, isRunDocument, listApps, loadTesting, needsInput, ok, portOpen, readState, reportPathFor, RUN_ID, runId,
  sleep, startTime, unverifiedApps, unverifiedReason, writeState, type App, type Entry, type Ready, type Response, type State,
} from './common.mts'

export interface StartOptions { plan?: string; run?: string; ready: string[]; timeout: number }

const POLL_MS = 300

function parseReady(values: string[]): Map<string, Ready> {
  return new Map(values.map(value => {
    const match = /^([^=]+)=(port|url|log):(.+)$/.exec(value)
    if (!match || (match[2] === 'port' && !(Number(match[3]) > 0))) throw new Error(`Неверный --ready ${value}: ожидается <имя>=<port|url|log>:<значение>.`)
    const [, name, kind, target] = match
    return [name, (kind === 'port' ? { port: Number(target) } : { [kind]: target }) as Ready]
  }))
}

async function isReady(root: string, ready: Ready, log: string): Promise<boolean> {
  if ('port' in ready) return portOpen(ready.port)
  if ('log' in ready) return existsSync(join(root, log)) && readFileSync(join(root, log), 'utf8').includes(ready.log)
  try {
    await fetch(ready.url, { signal: AbortSignal.timeout(2000), redirect: 'manual' })
    return true
  } catch {
    return false
  }
}

function ports(ready: Ready): number[] {
  if ('port' in ready && Number.isInteger(ready.port) && ready.port > 0 && ready.port <= 65535) return [ready.port]
  if ('url' in ready) {
    const url = new URL(ready.url)
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        ? [Number(url.port || (url.protocol === 'https:' ? 443 : 80))]
        : []
    }
  }
  if ('log' in ready && typeof ready.log === 'string' && ready.log) return []
  throw new Error('Готовность требует TCP-порт, HTTP(S) URL или строку лога.')
}

async function launch(root: string, app: App, appPorts: number[]): Promise<Entry> {
  const log = `tmp/logs/${app.name}.log`
  mkdirSync(join(root, 'tmp/logs'), { recursive: true })
  if (!artifactStat(root, 'tmp/logs')?.isDirectory()) throw new Error('Для логов нужен обычный каталог tmp/logs.')
  const output = openSync(join(root, log), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW)
  // detached создаёт свою группу процессов, поэтому pid лидера равен pgid.
  try {
    const child = spawn(app.start, { cwd: root, shell: true, detached: true, stdio: ['ignore', output, output] })
    await once(child, 'spawn')
    child.unref()
    const pid = child.pid!
    return { name: app.name, command: app.start, pid, pgid: pid, started: startTime(pid), ports: appPorts, log, owned: true }
  } finally {
    closeSync(output)
  }
}

async function terminate(entry: Entry, graceMs: number): Promise<boolean> {
  for (const [signal, wait] of [['SIGTERM', graceMs], ['SIGKILL', 5000]] as const) {
    if (!alive(entry)) return true
    try {
      process.kill(-entry.pgid, signal)
    } catch {
      return !alive(entry)
    }
    for (const deadline = Date.now() + wait; Date.now() < deadline && alive(entry);) await sleep(POLL_MS)
  }
  return !alive(entry)
}

const logTail = (root: string, log: string): string => readFileSync(join(root, log), 'utf8').split('\n').slice(-40).join('\n')

export async function start(root: string, options: StartOptions): Promise<Response> {
  const { plan } = options
  if (!isRunDocument(plan, '-test-plan.md') || !artifactStat(root, plan)?.isFile()) {
    return blocked('Укажите --plan: сохранённый файл *-test-plan.md в tmp/ или docs/<фича>/steps/<шаг>/.')
  }
  if (options.run && !RUN_ID.test(options.run)) return blocked('Укажите --run в формате YYYY-MM-DD-HHmm из inspect.')

  const overrides = parseReady(options.ready)
  const apps = listApps(root, loadTesting(root)).map(app => ({ ...app, ready: overrides.get(app.name) ?? app.ready }))
  if (new Set(apps.map(app => app.name)).size !== apps.length) return blocked('Имена приложений должны быть уникальными.')
  const unnamed = apps.filter(app => !/^[\w.-]+$/.test(app.name)).map(app => app.name)
  if (unnamed.length) return blocked(`Имя приложения не годится для файла лога: ${unnamed.join(', ')}.`)
  const unknown = apps.filter(app => !app.ready).map(app => app.name)
  if (unknown.length) {
    return needsInput(
      `Как понять, что приложения готовы: ${unknown.join(', ')}? Найдите порт или строку лога в коде и передайте --ready <имя>=<port|url|log>:<значение>. Не придумывайте значения.`,
      { apps: unknown },
    )
  }

  const configured = apps.map(app => {
    const ready = app.ready!
    try {
      return { app, ready, appPorts: ports(ready) }
    } catch {
      throw new Error(`У приложения ${app.name} неверная проверка готовности. Проверьте порт, HTTP(S) URL или строку лога.`)
    }
  })
  const previous = readState(root)
  const unverified = unverifiedApps(previous)
  if (unverified.length) return blocked(unverifiedReason(unverified))
  const running = new Map((previous?.apps ?? []).filter(alive).map(entry => [entry.name, entry]))
  if (running.size && (previous?.planPath !== plan || (options.run && options.run !== previous.run))) {
    return blocked(`Прогон ${previous?.run} ещё работает. Выполните stop перед запуском другого прогона.`)
  }
  const state: State = {
    startedAt: running.size ? previous!.startedAt : new Date().toISOString(),
    run: running.size ? previous!.run : options.run ?? runId(),
    planPath: plan,
    reportPath: reportPathFor(plan),
    apps: [...running.values()],
  }
  writeState(root, state)
  const launched: Entry[] = []

  try {
    for (const { app, ready, appPorts } of configured) {
      let entry = running.get(app.name)
      if (!entry) {
        // По строке лога чужое приложение не распознать: лог прошлого запуска перезаписывается.
        const foreign = !('log' in ready) && (await isReady(root, ready, ''))
        entry = foreign
          ? { name: app.name, command: app.start, pid: 0, pgid: 0, ports: appPorts, log: `tmp/logs/${app.name}.log`, owned: false }
          : await launch(root, app, appPorts)
        if (entry.owned) launched.push(entry)
        state.apps.push(entry)
        writeState(root, state)
        if (foreign) continue
      }

      const deadline = Date.now() + options.timeout * 1000
      while (!(await isReady(root, ready, entry.log))) {
        const exited = !alive(entry)
        if (exited || Date.now() > deadline) {
          const tail = logTail(root, entry.log)
          for (const item of launched) item.stopped = await terminate(item, 5000)
          writeState(root, state)
          return failed(exited ? `Приложение ${app.name} завершилось до готовности.` : `Приложение ${app.name} не готово за ${options.timeout} с.`, { app: app.name, logTail: tail })
        }
        await sleep(POLL_MS)
      }
    }
  } catch (error) {
    for (const item of launched) item.stopped = await terminate(item, 5000)
    if (launched.length) writeState(root, state)
    throw error
  }

  return ok({ run: state.run, apps: state.apps.map(({ name, owned, log, ports: list }) => ({ name, owned, log, ports: list })) })
}

export async function stop(root: string, graceSeconds: number): Promise<Response> {
  const state = readState(root)
  if (!state) return ok({ stopped: [] })
  const unverified = unverifiedApps(state)
  if (unverified.length) return blocked(unverifiedReason(unverified))
  const stopped: string[] = []
  const survivors: string[] = []

  for (const entry of state.apps) {
    if (!entry.owned || entry.stopped) continue
    const wasAlive = alive(entry)
    entry.stopped = await terminate(entry, graceSeconds * 1000)
    if (!entry.stopped) survivors.push(entry.name)
    else if (wasAlive) stopped.push(entry.name)
  }
  writeState(root, state)

  const busy: { app: string; port: number; process: string }[] = []
  for (const entry of state.apps.filter(item => item.owned)) {
    for (const port of entry.ports) {
      if (!(await portOpen(port))) continue
      const listing = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout?.trim() ?? ''
      busy.push({ app: entry.name, port, process: listing })
    }
  }

  if (survivors.length || busy.length) {
    return failed('Не всё остановлено. Покажите пользователю занятые порты; неизвестные процессы не завершайте.', { stopped, survivors, busy })
  }
  return ok({ stopped })
}
