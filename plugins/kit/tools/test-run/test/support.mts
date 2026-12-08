import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { run } from '../cli/run.mts'

export const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

export const write = (root: string, path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

export const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8')
export const exists = (root: string, path: string): boolean => existsSync(join(root, path))

export const project = (testing?: object): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'test-run-')))
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'test')
  git(root, 'config', 'commit.gpgsign', 'false')
  write(root, '.gitignore', 'tmp/\n.env\n')
  if (testing) write(root, '.claude/dev-conventions.json', JSON.stringify({ testing }))
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'init')
  return root
}

export const cli = async (cwd: string, ...argv: string[]) => {
  const out: string[] = []
  const code = await run(argv, { cwd, out: text => out.push(text) })
  return { code, body: JSON.parse(out.join('\n')) }
}

export const listen = (port = 0): Promise<{ port: number; close(): Promise<void> }> =>
  new Promise((resolve, reject) => {
    const server: Server = createServer(socket => socket.destroy())
    server.once('error', reject)
    server.listen(port, () => {
      const address = server.address() as { port: number }
      resolve({ port: address.port, close: () => new Promise(done => server.close(() => done())) })
    })
  })

export const freePort = async (): Promise<number> => {
  const server = await listen()
  await server.close()
  return server.port
}

// Приложение с дочерним процессом: остановка только лидера оставила бы порт занятым.
export const serverCommand = (port: number): string =>
  `node -e "require('net').createServer().listen(${port}); console.log('ready line')" & wait`

export const PLAN = 'tmp/test-plans/2026-12-08-feature-test-plan.md'
export const REPORT = 'tmp/reports/2026-12-08-feature-test-report.md'
export const RUN = '2026-12-08-1200'
