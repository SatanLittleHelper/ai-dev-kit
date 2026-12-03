import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export interface PrInfo {
  state: 'open' | 'closed'
  merged: boolean
  headRef: string
  fromFork: boolean
  url: string
}

export type PrLookup = (root: string, number: number) => PrInfo | { error: string }

const PR_URL = /^https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/pulls?\/(\d+)\/?$/

const FORGEJO_CLI = fileURLToPath(new URL('../../forgejo/cli/main.mts', import.meta.url))

// Канонический вид ссылки для сравнения: без хвостового слеша, «pull» и «pulls» равны.
export const canonicalPrUrl = (value: string): string => value.trim().replace(/\/+$/, '').replace(/\/pulls?\/(\d+)$/, '/pulls/$1')

export function parsePrUrl(value: string): number | null {
  const match = PR_URL.exec(value.trim())
  return match ? Number(match[1]) : null
}

export type PrRunner = (command: string, args: string[], cwd: string) => { status: number | null; stdout: string; stderr: string; error?: Error }

const SCP_GITHUB = /^(?:[^@/:]+@)?github\.com:(.+)$/i
const REPO_PATH = /^\/?([^/]+)\/([^/]+?)(?:\.git)?\/?$/

// Репозиторий берётся только из origin: GH_REPO, GH_HOST и другие remote на выбор не влияют.
export function githubRepo(root: string): string | null {
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    const parsed = url.includes('://') ? new URL(url) : null
    const path = parsed ? (parsed.hostname.toLowerCase() === 'github.com' ? parsed.pathname : undefined) : SCP_GITHUB.exec(url)?.[1]
    const match = path === undefined ? null : REPO_PATH.exec(path)
    return match ? `github.com/${match[1]}/${match[2]}` : null
  } catch {
    return null
  }
}

const spawnRunner: PrRunner = (command, args, cwd) => spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 60_000 })

type PullJson = { state?: unknown; merged?: unknown; headRef?: unknown; headRefName?: unknown; fromFork?: unknown; isCrossRepository?: unknown; url?: unknown }

function fromGithub(pull: PullJson): PrInfo | null {
  if (!['OPEN', 'CLOSED', 'MERGED'].includes(pull.state as string) || typeof pull.headRefName !== 'string' || pull.headRefName === '' || typeof pull.isCrossRepository !== 'boolean' || typeof pull.url !== 'string' || parsePrUrl(pull.url) === null) return null
  return { state: pull.state === 'OPEN' ? 'open' : 'closed', merged: pull.state === 'MERGED', headRef: pull.headRefName, fromFork: pull.isCrossRepository, url: pull.url }
}

function fromForgejo(pull: PullJson): PrInfo | null {
  if ((pull.state !== 'open' && pull.state !== 'closed') || typeof pull.headRef !== 'string' || typeof pull.fromFork !== 'boolean') return null
  return { state: pull.state, merged: pull.merged === true, headRef: pull.headRef, fromFork: pull.fromFork, url: typeof pull.url === 'string' ? pull.url : '' }
}

export const createLookup = (run: PrRunner): PrLookup => (root, number) => {
  const repo = githubRepo(root)
  const { name, command, args, parse } = repo
    ? { name: 'gh', command: 'gh', args: ['pr', 'view', String(number), '--repo', repo, '--json', 'state,headRefName,isCrossRepository,url'], parse: fromGithub }
    : { name: 'forgejo CLI', command: process.execPath, args: [FORGEJO_CLI, 'pr', 'get', String(number)], parse: fromForgejo }
  const result = run(command, args, root)
  if (result.error || result.status !== 0) return { error: (result.error?.message ?? result.stderr.trim()) || `${name} завершился с кодом ${result.status}` }

  try {
    const pull = JSON.parse(result.stdout) as PullJson
    return parse(pull) ?? { error: `${name} вернул неполные данные PR.` }
  } catch {
    return { error: `${name} вернул некорректный JSON.` }
  }
}

export const lookupPr: PrLookup = createLookup(spawnRunner)

export function currentBranch(root: string): string {
  try {
    return execFileSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}
