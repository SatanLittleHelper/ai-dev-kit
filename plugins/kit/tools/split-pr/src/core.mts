import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Files } from './files.mts'

export interface RunResult { code: number; stdout: string; stderr: string }
export type Runner = (command: string, args: string[], options: { cwd: string; env?: Record<string, string> }) => RunResult

export const processRunner = (env: NodeJS.ProcessEnv): Runner => (command, args, options) => {
  const result = spawnSync(command, args, { cwd: options.cwd, env: { ...env, ...options.env }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr || result.error?.message || '' }
}

export type Status = 'planned' | 'approved' | 'committed' | 'review-passed' | 'pr-created'

export interface Block {
  index: number
  branch: string
  baseBranch: string
  files: Files
  status: Status
  commitMessage: string
  commitSha: string | null
  prUrl: string | null
  prTitle: string | null
}

export interface State {
  sourceBranch: string
  baseBranch: string
  createdAt: string
  updatedAt: string
  totalFiles: { logic: number; assets: number }
  originalFiles: string[]
  renames?: Record<string, string>
  blocks: Block[]
  unassignedFiles: string[]
}

export class Fail extends Error {}

export interface Context { root: string; run: Runner; env: NodeJS.ProcessEnv }

export function git(ctx: Context, args: string[], env?: Record<string, string>): string {
  const result = ctx.run('git', ['--literal-pathspecs', ...args], { cwd: ctx.root, env })
  if (result.code !== 0) throw new Fail(`git ${args[0]}: ${result.stderr.trim() || result.stdout.trim() || `код ${result.code}`}`)
  return result.stdout
}

export const currentBranch = (ctx: Context): string => {
  const result = ctx.run('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: ctx.root })
  if (result.code !== 0) throw new Fail('HEAD не указывает на ветку.')
  return result.stdout.trim()
}

export const branchSha = (ctx: Context, branch: string): string | null => {
  const result = ctx.run('git', ['rev-parse', '-q', '--verify', `refs/heads/${branch}`], { cwd: ctx.root })
  return result.code === 0 ? result.stdout.trim() : null
}

export const STORE = '.claude/pr-split'
const slug = (branch: string): string => branch.replaceAll('/', '-')
export const statePath = (ctx: Context, source: string): string => join(ctx.root, STORE, `${slug(source)}-state.json`)
export const planPath = (ctx: Context, source: string): string => join(ctx.root, STORE, `${slug(source)}-plan.md`)

export const blockFiles = (block: Block): string[] => [...block.files.logic, ...block.files.assets]

const sha = (ctx: Context, ref: string): string | null => {
  const result = ctx.run('git', ['rev-parse', '-q', '--verify', `${ref}^{commit}`], { cwd: ctx.root })
  return result.code === 0 ? result.stdout.trim() : null
}

// Коммит, на котором должен стоять блок: коммит предыдущего блока или родитель backup.
export const expectedParent = (ctx: Context, state: State, block: Block): string => {
  const previous = state.blocks[state.blocks.indexOf(block) - 1]
  const parent = previous ? previous.commitSha : sha(ctx, `refs/heads/${state.sourceBranch}_backup^`)
  if (!parent) throw new Fail(`Не определить, на каком коммите должен стоять блок ${block.index}: нет backup-ветки или SHA предыдущего блока.`)
  return parent
}

export const renamedFrom = (renames: Record<string, string> | undefined, path: string): string | undefined =>
  renames && Object.hasOwn(renames, path) ? renames[path] : undefined

export function requireNoOperation(ctx: Context): void {
  for (const ref of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    if (ctx.run('git', ['rev-parse', '-q', '--verify', ref], { cwd: ctx.root }).code === 0) throw new Fail(`Не завершена операция Git (${ref}).`)
  }
}

export const withSources = (state: State, paths: string[]): string[] =>
  paths.flatMap(path => {
    const from = renamedFrom(state.renames, path)
    return from ? [path, from] : [path]
  })

// Чем HEAD отличается от согласованного блока; null — коммит соответствует плану.
export function mismatch(ctx: Context, state: State, block: Block): { message: string; extra: string[]; missing: string[] } | null {
  const parent = expectedParent(ctx, state, block)
  const expected = new Set(withSources(state, blockFiles(block)))
  const actual = new Set(git(ctx, ['diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', 'HEAD']).split('\0').filter(Boolean))
  const extra = [...actual].filter(path => !expected.has(path))
  const missing = [...expected].filter(path => !actual.has(path))
  const problems = [
    sha(ctx, 'HEAD^') !== parent && 'поверх предыдущего блока должен быть ровно один коммит',
    git(ctx, ['log', '-1', '--format=%s']).trim() !== block.commitMessage.trim() && 'сообщение коммита отличается от согласованного',
    extra.length && `лишние файлы: ${extra.join(', ')}`,
    missing.length && `нет файлов: ${missing.join(', ')}`,
  ].filter(Boolean)
  return problems.length ? { message: `Коммит блока ${block.index} расходится с планом: ${problems.join('; ')}.`, extra, missing } : null
}

export function checkInvariant(state: State): void {
  const counted = [...state.blocks.filter(block => block.status !== 'planned').flatMap(blockFiles), ...state.unassignedFiles].sort()
  const original = [...state.originalFiles].sort()
  if (counted.length !== original.length || counted.some((path, i) => path !== original[i])) {
    const lost = original.filter(path => !counted.includes(path))
    const extra = counted.filter((path, i) => !original.includes(path) || counted[i - 1] === path)
    throw new Fail(`Нарушена сохранность файлов. Потеряны: ${lost.join(', ') || '—'}. Лишние или повторные: ${extra.join(', ') || '—'}.`)
  }
}

export function save(ctx: Context, state: State): void {
  checkInvariant(state)
  state.updatedAt = new Date().toISOString()
  const path = statePath(ctx, state.sourceBranch)
  mkdirSync(join(ctx.root, STORE), { recursive: true })
  writeFileSync(`${path}.tmp`, `${JSON.stringify(state, null, 2)}\n`)
  renameSync(`${path}.tmp`, path)
}

export function findState(ctx: Context, branch: string): { state?: State; backup: boolean } {
  const dir = join(ctx.root, STORE)
  if (!existsSync(dir)) return { backup: false }
  const states: State[] = readdirSync(dir).filter(name => name.endsWith('-state.json'))
    .map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')))
  const backup = states.find(state => branch === `${state.sourceBranch}_backup`)
  if (backup) return { state: backup, backup: true }
  return { state: states.find(state => state.sourceBranch === branch || state.blocks.some(block => block.branch === branch)), backup: false }
}
