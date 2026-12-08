import { parseArgs } from 'node:util'
import { start, stop } from '../src/apps.mts'
import { cleanup } from '../src/cleanup.mts'
import { blocked, repoRoot, withRunLock, type Response } from '../src/common.mts'
import { inspect } from '../src/inspect.mts'
import { preflight } from '../src/preflight.mts'
import { browserCheck, summary } from '../src/report.mts'

export interface Io { cwd: string; out(text: string): void }

const EXIT_CODES = { ok: 0, failed: 1, blocked: 2, 'needs-input': 2 } as const

const USAGE = `Использование: test-run <команда> [--text]
  preflight
  inspect [--base <ref>]
  start --plan <путь> [--run <id>] [--ready <имя>=<port|url|log>:<значение>] [--timeout <сек>]
  stop [--grace <сек>]
  browser-check --args="<аргументы Playwright MCP>"
  summary --plan <путь> --results <файл.json>
  cleanup`

const seconds = (value: string | undefined, fallback: number): number => {
  const parsed = value === undefined ? fallback : Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`Ожидается положительное число секунд, получено ${value}.`)
  return parsed
}

async function dispatch(argv: string[], cwd: string): Promise<{ response: Response; text: boolean }> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      text: { type: 'boolean' }, base: { type: 'string' }, plan: { type: 'string' }, run: { type: 'string' },
      ready: { type: 'string', multiple: true }, timeout: { type: 'string' }, grace: { type: 'string' },
      args: { type: 'string' }, results: { type: 'string' },
    },
  })
  const root = repoRoot(cwd)
  const commands: Record<string, () => Response | Promise<Response>> = {
    preflight: () => preflight(root),
    inspect: () => inspect(root, values.base),
    start: () => withRunLock(root, () => start(root, { plan: values.plan, run: values.run, ready: values.ready ?? [], timeout: seconds(values.timeout, 300) })),
    stop: () => withRunLock(root, () => stop(root, seconds(values.grace, 20))),
    'browser-check': () => browserCheck(values.args),
    summary: () => summary(root, values.plan, values.results),
    cleanup: () => withRunLock(root, () => cleanup(root)),
  }
  const command = positionals.length === 1 && Object.hasOwn(commands, positionals[0]) ? commands[positionals[0]] : undefined
  return { response: command ? await command() : blocked(USAGE), text: Boolean(values.text) }
}

const humanize = (response: Response): string =>
  Object.entries(response)
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}`)
    .join('\n')

export async function run(argv: string[], io: Io): Promise<number> {
  const { response, text } = await dispatch(argv, io.cwd).catch(error => ({
    response: blocked(error instanceof Error ? error.message : String(error)),
    text: argv.includes('--text'),
  }))
  io.out(text ? humanize(response) : JSON.stringify(response))
  return EXIT_CODES[response.result]
}
