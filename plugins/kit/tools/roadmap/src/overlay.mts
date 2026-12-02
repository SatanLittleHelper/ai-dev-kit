import { fileURLToPath } from 'node:url'
import { remoteUrl, requireGit, revision } from './git.mts'
import { gitRef } from './source.mts'
import type { Source } from './source.mts'
import { parseStateText } from './state.mts'
import { errorMessage } from './types.mts'
import type { Runner, RunResult, StateStep } from './types.mts'

export type PrSync = { state: 'ok' } | { state: 'skipped'; reason: string }

interface Pull {
  number: number
  head: string
  base: string
  sha?: string
  paths: string[]
}

export interface PullSnapshot extends Pull {
  sha: string
  state: (slug: string) => StateStep[]
  changed: Map<string, Map<string, StateStep>>
}

const STATE_PATH = /^docs\/([^/]+)\/roadmap-state\.json$/
const FORGEJO = fileURLToPath(new URL('../../forgejo/cli/main.mts', import.meta.url))
const GH_FIELDS = 'number,title,headRefName,baseRefName,headRefOid,isCrossRepository,url,files'

function githubOrigin(url: string): boolean {
  if (url.includes('://')) return new URL(url).hostname === 'github.com'
  return /^(?:[^@/:]+@)?github\.com:/i.test(url)
}

interface PullInfo {
  number: number
  headRefName?: string
  baseRefName?: string
  headRefOid?: string
  isCrossRepository?: boolean
  files?: { path: string }[]
  headRef?: string
  baseRef?: string
  headSha?: string
  fromFork?: boolean
}

function jsonList<T>(response: RunResult, operation: string): T[] {
  if (response.code !== 0) throw new Error(`${operation}: ${response.stderr.trim() || `код ${response.code}`}`)
  const value: unknown = JSON.parse(response.stdout)
  if (!Array.isArray(value)) throw new Error(`${operation}: ожидается массив JSON.`)
  return value
}

function listPulls(root: string, run: Runner, env: NodeJS.ProcessEnv): Pull[] {
  const isGithub = githubOrigin(remoteUrl(run, root))
  const execute = (args: string[]) => isGithub ? run('gh', args, { cwd: root }) : run('node', [FORGEJO, ...args], { cwd: root })
  if (!isGithub && !env.FORGEJO_TOKEN && !env.GITEA_TOKEN) {
    throw new Error('Для Forgejo не задан FORGEJO_TOKEN или GITEA_TOKEN.')
  }

  const args = isGithub ? ['pr', 'list', '--state', 'open', '--limit', '100', '--json', GH_FIELDS] : ['pr', 'list']
  const listed = jsonList<PullInfo>(execute(args), 'Не удалось получить список открытых PR')
  const pulls: Pull[] = []
  for (const pull of listed) {
    if (pull.isCrossRepository || pull.fromFork) continue
    const head = isGithub ? pull.headRefName : pull.headRef
    const base = isGithub ? pull.baseRefName : pull.baseRef
    if (!Number.isSafeInteger(pull.number) || pull.number < 1 || typeof head !== 'string' || typeof base !== 'string') {
      throw new Error('Неверные данные открытого PR.')
    }
    const files = isGithub
      ? pull.files?.map(file => file.path)
      : jsonList<string>(execute(['pr', 'files', String(pull.number)]), `Не удалось получить файлы PR #${pull.number}`)
    if (!files || files.some(path => typeof path !== 'string')) throw new Error(`Неверный список файлов PR #${pull.number}.`)
    const paths = [...new Set(files.filter(path => STATE_PATH.test(path)))]
    if (paths.length) pulls.push({ number: pull.number, head, base, sha: isGithub ? pull.headRefOid : pull.headSha, paths })
  }
  return pulls.sort((a, b) => a.number - b.number)
}

function stateAt(source: Source, slug: string, warn: (message: string) => void): StateStep[] {
  const result = source.read(`docs/${slug}/roadmap-state.json`)
  if (result.kind === 'missing') return []
  const parsed = result.kind === 'ok' ? parseStateText(result.text) : result
  if (parsed.kind === 'ok') return parsed.state.steps
  warn(`${slug}: ${parsed.message}`)
  return []
}

function differs(before: StateStep | undefined, after: StateStep): boolean {
  return !before || before.status !== after.status || before.specPath !== after.specPath
    || before.testPlanPath !== after.testPlanPath || before.planPath !== after.planPath
}

export function syncPulls(
  root: string, run: Runner, env: NodeJS.ProcessEnv, main: Map<string, Map<string, StateStep>>, warn: (message: string) => void,
): { prSync: PrSync; pulls: PullSnapshot[] } {
  const snapshots: PullSnapshot[] = []
  try {
    for (const pull of listPulls(root, run, env)) {
      const { head, number } = pull
      const ref = `refs/heads/${head}`
      if (run('git', ['check-ref-format', ref], { cwd: root }).code !== 0) {
        warn(`PR #${number}: неверное имя ветки.`)
        continue
      }
      requireGit(run('git', ['fetch', 'origin', ref], { cwd: root }), `Не удалось обновить ветку PR #${number}`)
      const sha = revision(run, root, `refs/remotes/origin/${head}`)
      if (pull.sha && sha !== pull.sha) {
        warn(`PR #${number}: коммит ветки origin/${head} не совпадает с вершиной PR.`)
        continue
      }
      const source = gitRef(run, root, sha)
      const cache = new Map<string, StateStep[]>()
      const state = (slug: string) => {
        if (!cache.has(slug)) cache.set(slug, stateAt(source, slug, message => warn(`PR #${number}: ${message}`)))
        return cache.get(slug) ?? []
      }
      const changed = new Map<string, Map<string, StateStep>>()
      for (const path of pull.paths) {
        const slug = STATE_PATH.exec(path)![1]
        const before = main.get(slug)
        const steps = state(slug).filter(step => differs(before?.get(step.id), step))
        changed.set(slug, new Map(steps.map(step => [step.id, step])))
      }
      snapshots.push({ ...pull, sha, state, changed })
    }
    return { prSync: { state: 'ok' }, pulls: snapshots }
  } catch (error) {
    return { prSync: { state: 'skipped', reason: errorMessage(error) }, pulls: [] }
  }
}
