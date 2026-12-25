import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createForgejo } from '../src/provider.mts'
import type { Http } from '../src/types.mts'
import { run } from './run.mts'
import type { Io } from './run.mts'
import { homedir } from 'node:os'
import { recordMark } from '../../shared/activity.mts'

const HTTP_TIMEOUT_MS = 30_000
const SESSION_TIMEOUT_MS = 10_000

const http: Http = async (url, init) => {
  const creatingPull = init?.method === 'POST' && new URL(url).pathname.endsWith('/pulls')
  const response = await fetch(url, creatingPull ? { ...init, redirect: 'error' } : init)
  const headers: Record<string, string> = {}
  response.headers.forEach((value, key) => { headers[key] = value })
  return { status: response.status, ok: response.ok, headers, text: await response.text() }
}

// Only request timeouts may stop keeping the process alive; reconciliation must finish.
const sleep = (ms: number, { ref = true }: { ref?: boolean } = {}): Promise<void> => new Promise(resolve => {
  const timer = setTimeout(resolve, ms)
  if (!ref) timer.unref()
})

function remoteUrl(): string {
  try {
    return execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

export function main(argv = process.argv.slice(2), beforeCreate?: Io['beforeCreate']): Promise<number> {
  return run(argv, {
    mark: key => recordMark({ env: process.env, home: homedir(), key, now: new Date() }),
    env: name => process.env[name],
    remoteUrl,
    readFile: path => readFileSync(path, 'utf8'),
    writeFile: (path, text) => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    },
    removeFile: path => {
      if (existsSync(path)) rmSync(path)
    },
    git: args => {
      try {
        return { code: 0, stdout: execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 }) }
      } catch (error) {
        const failure = error as { status?: number; stdout?: string }
        return { code: failure.status ?? 1, stdout: failure.stdout ?? '' }
      }
    },
    listDir: path => readdirSync(path),
    out: text => process.stdout.write(`${text}\n`),
    err: text => process.stderr.write(`${text}\n`),
    createProvider: ({ repo, token }) => createForgejo({ repo, token, http, sleep, timeoutMs: HTTP_TIMEOUT_MS }),
    sessionHttp: async (method, url, body) => {
      const response = await fetch(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body, redirect: 'error', signal: AbortSignal.timeout(SESSION_TIMEOUT_MS) })
      return { status: response.status, text: await response.text() }
    },
    sleep,
    beforeCreate,
  })
}

if (process.argv[1] && existsSync(process.argv[1]) && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  process.exitCode = await main()
}
