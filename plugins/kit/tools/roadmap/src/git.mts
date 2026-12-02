import { spawnSync } from 'node:child_process'
import type { RunResult, Runner } from './types.mts'

export class SnapshotError extends Error {}

export function processRunner(env: NodeJS.ProcessEnv = process.env): Runner {
  return (command, args, options) => {
    const result = spawnSync(command, args, { cwd: options?.cwd, env, encoding: 'utf8' })
    return {
      code: result.status ?? 1,
      stdout: result.stdout ?? '',
      stderr: result.stderr || result.error?.message || '',
    }
  }
}

export function requireGit(result: RunResult, operation: string): string {
  if (result.code !== 0) {
    throw new SnapshotError(`${operation}: ${result.stderr.trim() || `git завершился с кодом ${result.code}`}`)
  }
  return result.stdout.trim()
}

export const fetchOrigin = (run: Runner, cwd: string): void => {
  requireGit(run('git', ['fetch', 'origin', '--prune'], { cwd }), 'Не удалось обновить origin')
}

export function defaultBranch(run: Runner, cwd: string): string {
  const ref = requireGit(run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd }), 'Не удалось определить основную ветку')
  if (!ref.startsWith('origin/') || ref === 'origin/') throw new SnapshotError('Не удалось определить основную ветку origin.')
  return ref.slice('origin/'.length)
}

export function revision(run: Runner, cwd: string, ref: string): string {
  const sha = requireGit(run('git', ['rev-parse', '--verify', `${ref}^{commit}`], { cwd }), `Не удалось разрешить коммит ${ref}`)
  if (!/^[\da-f]{40}(?:[\da-f]{24})?$/.test(sha)) throw new SnapshotError(`Git не вернул SHA коммита ${ref}.`)
  return sha
}

export function behind(run: Runner, cwd: string, sha: string): number {
  const count = requireGit(run('git', ['rev-list', '--count', `HEAD..${sha}`], { cwd }), 'Не удалось определить отставание')
  if (!/^\d+$/.test(count)) throw new SnapshotError('Git не вернул число коммитов отставания.')
  return Number(count)
}

export const remoteUrl = (run: Runner, cwd: string): string =>
  requireGit(run('git', ['remote', 'get-url', 'origin'], { cwd }), 'Не удалось прочитать URL origin')
