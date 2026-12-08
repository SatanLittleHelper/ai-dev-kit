import { spawnSync } from 'node:child_process'

export type RunResult = { code: number; stdout: string; stderr: string }
export type Runner = (command: string, args: string[], cwd: string) => RunResult

export const systemRunner: Runner = (command, args, cwd) => {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    // Без демона и вопросов: генераторы запускаются без терминала.
    env: { ...process.env, CI: 'true', NX_DAEMON: 'false' },
  })
  return {
    code: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.error ? result.error.message : (result.stderr ?? ''),
  }
}
