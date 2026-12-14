import { basename, dirname, join, resolve } from 'node:path'
import { mainCheckout } from './launches.mts'
import { errorMessage } from './types.mts'
import type { Runner } from './types.mts'

export interface WorktreeRequest { roadmap: string; id: string; branch: string; ticket: string; base: string; prompt: string }
export interface Created { path: string; branch: string; session?: string; failure?: string }

export interface Backend {
  name: 'orca' | 'git'
  plannedPath(request: { roadmap: string; id: string }): string | undefined
  create(request: WorktreeRequest): Created
  start?(request: WorktreeRequest, created: Created): { session?: string; failure?: string }
  remove(created: { path: string; requested: string; actual: string }): string[]
}

export function gitBackend({ run, root, dir }: { run: Runner; root: string; dir?: string }): Backend {
  const main = mainCheckout(run, root)
  const parent = dir === undefined ? dirname(main) : resolve(root, dir)
  const pathFor = ({ roadmap, id }: { roadmap: string; id: string }): string => join(parent, `${basename(main)}-${roadmap}-${id}`)
  return {
    name: 'git',
    plannedPath: pathFor,
    create(request) {
      const path = pathFor(request)
      const added = run('git', ['worktree', 'add', '--no-track', path, '-b', request.branch, `refs/remotes/origin/${request.base}`], { cwd: root })
      if (added.code !== 0) throw new Error(`git worktree add: ${added.stderr.trim() || `код ${added.code}`}`)
      const head = run('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: path })
      return { path, branch: head.code === 0 ? head.stdout.trim() : '' }
    },
    remove({ path, requested }) {
      const warnings: string[] = []
      const removed = run('git', ['worktree', 'remove', '--force', path], { cwd: root })
      if (removed.code !== 0) warnings.push(`Не удалось удалить worktree ${path}: ${removed.stderr.trim()}`)
      const deleted = run('git', ['branch', '-D', '--', requested], { cwd: root })
      if (deleted.code !== 0) warnings.push(`Не удалось удалить ветку ${requested}: ${deleted.stderr.trim()}`)
      return warnings
    },
  }
}

function parseJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout)
  } catch {
    return undefined
  }
}

const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined

export function orcaAvailable(run: Runner, root: string): boolean {
  const status = run('orca', ['status', '--json'], { cwd: root })
  if (status.code !== 0) return false
  if (field(field(field(parseJson(status.stdout), 'result'), 'runtime'), 'reachable') !== true) return false
  const repos = run('orca', ['repo', 'list', '--json'], { cwd: root })
  if (repos.code !== 0) return false
  const list = field(field(parseJson(repos.stdout), 'result'), 'repos')
  const main = mainCheckout(run, root)
  return Array.isArray(list) && list.some(repo => field(repo, 'path') === main)
}

export function installedAgents(run: Runner, root: string): string[] {
  const reply = run('orca', ['agent', 'installed', '--json'], { cwd: root })
  const list = field(field(parseJson(reply.stdout), 'result'), 'agents')
  return Array.isArray(list) ? list.flatMap(agent => typeof field(agent, 'id') === 'string' ? [field(agent, 'id') as string] : []) : []
}

export function parseCreated(stdout: string): Created {
  const worktree = field(field(parseJson(stdout), 'result'), 'worktree')
  const path = field(worktree, 'path')
  const branch = field(worktree, 'branch')
  if (typeof path !== 'string' || typeof branch !== 'string') throw new Error('orca worktree create: в ответе нет пути или ветки worktree.')
  return { path, branch: branch.replace(/^refs\/heads\//, '') }
}

// Успех запуска агента: launch.outcome.kind — chat или terminal и непустой handle; у старых хостов дескриптор лежит в agentTerminalHandle.
export function parseLaunched(stdout: string): { session?: string; failure?: string } {
  const result = field(parseJson(stdout), 'result')
  const outcome = field(field(result, 'launch'), 'outcome') ?? field(result, 'outcome')
  const kind = field(outcome, 'kind')
  const legacy = field(result, 'agentTerminalHandle')
  const handle = field(outcome, 'handle') ?? legacy
  const started = typeof handle === 'string' && handle !== '' && (kind === 'chat' || kind === 'terminal' || handle === legacy)
  return started ? { session: handle } : { failure: `сессия агента не запущена (${typeof kind === 'string' ? kind : 'нет данных'})` }
}

export function orcaBackend({ run, root, agent }: { run: Runner; root: string; agent: string }): Backend {
  const repo = `path:${mainCheckout(run, root)}`
  return {
    name: 'orca',
    plannedPath: () => undefined,
    create(request) {
      const args = [
        'worktree', 'create', '--repo', repo, '--name', `${request.roadmap}-${request.id}`, '--branch', request.branch,
        '--base-branch', `origin/${request.base}`, '--reference', request.ticket, '--json',
      ]
      const reply = run('orca', args, { cwd: root })
      if (reply.code !== 0) throw new Error(`orca worktree create: ${reply.stderr.trim() || reply.stdout.trim() || `код ${reply.code}`}`)
      try {
        return parseCreated(reply.stdout)
      } catch (error) {
        throw new Error(`${errorMessage(error)} Проверьте и при необходимости удалите созданный worktree вручную. Ответ Orca: ${reply.stdout.trim()}`)
      }
    },
    start(request, created) {
      const reply = run('orca', ['agent', 'launch', '--agent', agent, '--worktree', `path:${created.path}`, '--prompt', request.prompt, '--json'], { cwd: root })
      if (reply.code !== 0) return { failure: `orca agent launch: ${reply.stderr.trim() || reply.stdout.trim() || `код ${reply.code}`}` }
      return parseLaunched(reply.stdout)
    },
    remove({ path, actual }) {
      const warnings: string[] = []
      const reply = run('orca', ['worktree', 'rm', '--worktree', `path:${path}`, '--force', '--delete-branch', '--json'], { cwd: root })
      if (reply.code !== 0) warnings.push(`Не удалось удалить worktree ${path}: ${reply.stderr.trim()}`)
      if (run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${actual}`], { cwd: root }).code === 0) {
        const deleted = run('git', ['branch', '-D', '--', actual], { cwd: root })
        if (deleted.code !== 0) warnings.push(`Не удалось удалить ветку ${actual}: ${deleted.stderr.trim()}`)
      }
      return warnings
    },
  }
}
