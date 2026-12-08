import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkPlan, layout, prRoute, renderPlan } from './blocks.mts'
import type { PlanBlock } from './blocks.mts'
import { blockFiles, branchSha, currentBranch, expectedParent, Fail, findState, git, mismatch, planPath, requireNoOperation, save, statePath, STORE, withSources } from './core.mts'
import type { Block, Context, State } from './core.mts'
import { parseNameStatus, splitKinds } from './files.mts'

export interface Response { result: 'ok' | 'partial' | 'needs-input'; message: string; [key: string]: unknown }

const ok = (message: string, data: Record<string, unknown> = {}): Response => ({ result: 'ok', message, ...data })
const list = (raw: string): string[] => raw.split('\0').filter(Boolean)
const stagedFiles = (ctx: Context): string[] => list(git(ctx, ['diff', '--cached', '--name-only', '-z']))

function requireState(ctx: Context): State {
  const { state, backup } = findState(ctx, currentBranch(ctx))
  if (backup) throw new Fail('Это backup-ветка разбиения; переключитесь на рабочую ветку.')
  if (!state) throw new Fail('Для текущей ветки разбиения нет: сначала init.')
  return state
}

function currentBlock(state: State): Block {
  const block = state.blocks.find(item => item.status !== 'pr-created')
  if (!block) throw new Fail('Незавершённых блоков нет: сначала plan.')
  return block
}

function requireBranch(ctx: Context, block: Block): void {
  const branch = currentBranch(ctx)
  if (branch !== block.branch) throw new Fail(`Блок ${block.index} живёт в ветке ${block.branch}, а текущая — ${branch}.`)
}

export function init(ctx: Context, base: string, unstage: boolean): Response {
  const source = currentBranch(ctx)
  const backup = `${source}_backup`
  const trunk = ctx.run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: ctx.root }).stdout.trim().replace(/^origin\//, '')
  if ([base, trunk, 'main', 'master', 'trunk'].includes(source)) throw new Fail(`Ветка ${source} основная или совпадает с base: перенесите изменения в рабочую ветку.`)
  if (findState(ctx, source).state || existsSync(statePath(ctx, source))) throw new Fail('Состояние разбиения для этой ветки уже есть: используйте status.')
  requireNoOperation(ctx)
  if (branchSha(ctx, backup)) throw new Fail(`Ветка ${backup} уже существует; переименуйте или удалите её вручную.`)
  if (list(git(ctx, ['diff', '--name-only', '--diff-filter=U', '-z'])).length) throw new Fail('Есть неразрешённые конфликты.')
  const staged = stagedFiles(ctx)
  if (staged.length) {
    if (!unstage) {
      return { result: 'needs-input', message: 'В индексе есть изменения.', question: 'Снять изменения с индекса перед разбиением? Содержимое файлов не меняется.', options: ['Снять (init --unstage)', 'Остановиться'] }
    }
    const indexOnly = list(git(ctx, ['diff', '--name-only', '--no-renames', '-z'])).filter(path => staged.includes(path))
    const untrackedOnly = list(git(ctx, ['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=D', '-z']))
      .filter(path => existsSync(join(ctx.root, path)))
    if (untrackedOnly.length) throw new Fail(`Файлы убраны из индекса, но остались на диске: ${untrackedOnly.join(', ')}. Снятие с индекса отменило бы это; удалите файлы или верните их в индекс.`)
    if (indexOnly.length) throw new Fail(`Версия в индексе отличается от рабочей копии и пропала бы: ${indexOnly.join(', ')}. Сохраните нужную версию и снимите файлы с индекса.`)
  }

  const dir = mkdtempSync(join(tmpdir(), 'split-pr-index-'))
  const env = { GIT_INDEX_FILE: join(dir, 'index') }
  try {
    // Копия настоящего индекса сохраняет файлы, добавленные через git add -f.
    const index = resolve(ctx.root, git(ctx, ['rev-parse', '--git-path', 'index']).trim())
    if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE)
    git(ctx, ['add', '-A'], env)
    git(ctx, ['reset', '-q', 'HEAD', '--', STORE], env)
    const tree = git(ctx, ['write-tree'], env).trim()
    const entries = parseNameStatus(git(ctx, ['diff', '--name-status', '-z', '-M', '-l0', 'HEAD', tree]))
    if (!entries.length) throw new Fail('Незакоммиченных изменений нет: разбивать нечего.')
    const commit = git(ctx, ['commit-tree', tree, '-p', 'HEAD', '-m', `backup: full pre-split snapshot of ${source}`]).trim()
    git(ctx, ['branch', backup, commit])
    if (staged.length) git(ctx, ['reset', '-q'])

    const originalFiles = entries.map(entry => entry.path)
    const kinds = splitKinds(originalFiles)
    const now = new Date().toISOString()
    save(ctx, {
      sourceBranch: source,
      baseBranch: base,
      createdAt: now,
      updatedAt: now,
      totalFiles: { logic: kinds.logic.length, assets: kinds.assets.length },
      originalFiles,
      renames: Object.fromEntries(entries.flatMap(entry => (entry.from ? [[entry.path, entry.from]] : []))),
      blocks: [],
      unassignedFiles: [...originalFiles],
    })
    return ok(`Разбиение создано: ${kinds.logic.length} logic, ${kinds.assets.length} assets. Backup: ${backup}.`, { backup, files: kinds })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function plan(ctx: Context, file: string, cwd: string): Response {
  const state = requireState(ctx)
  const kept = state.blocks.filter(block => block.status !== 'planned' && block.status !== 'approved')
  const taken = new Set(kept.flatMap(blockFiles))
  const remaining = state.originalFiles.filter(path => !taken.has(path))
  if (!remaining.length) throw new Fail('Все файлы уже в блоках с коммитом: перепланировать нечего.')

  let input: PlanBlock[]
  try {
    input = JSON.parse(readFileSync(resolve(cwd, file), 'utf8'))
  } catch (error) {
    throw new Fail(`Не удалось прочитать ${file}: ${(error as Error).message}`)
  }
  const problems = checkPlan(input, remaining)
  if (problems.length) throw new Fail(problems.join('\n'))

  const places = layout(state.sourceBranch, state.baseBranch, kept.length, input.length)
  for (const { branch, baseBranch } of places) {
    const sha = branch === state.sourceBranch ? null : branchSha(ctx, branch)
    // Ветка из прежнего плана, ещё без своих коммитов, остаётся пригодной.
    const own = state.blocks.some(block => block.branch === branch) && sha === branchSha(ctx, baseBranch)
    if (sha && !own) throw new Fail(`Ветка ${branch} уже существует.`)
  }

  const blocks: Block[] = places.map((place, i) => ({
    ...place,
    files: splitKinds(input[i].files),
    status: 'planned',
    commitMessage: input[i].commitMessage,
    commitSha: null,
    prUrl: null,
    prTitle: null,
  }))
  const path = planPath(ctx, state.sourceBranch)
  const markdown = renderPlan(places, input, state.renames)
  mkdirSync(join(ctx.root, STORE), { recursive: true })
  writeFileSync(path, markdown)
  save(ctx, { ...state, blocks: [...kept, ...blocks], unassignedFiles: remaining })
  return ok(`План из ${blocks.length} блоков записан: ${path}. Согласуйте его, затем approve.`, { planPath: path })
}

export function approve(ctx: Context): Response {
  const state = requireState(ctx)
  const planned = state.blocks.filter(block => block.status === 'planned')
  if (!planned.length) throw new Fail('Блоков, ждущих согласования, нет.')
  if (!existsSync(planPath(ctx, state.sourceBranch))) throw new Fail('Файла плана нет: повторите plan и согласуйте его.')
  for (const block of planned) block.status = 'approved'
  state.unassignedFiles = []
  save(ctx, state)
  rmSync(planPath(ctx, state.sourceBranch), { force: true })
  return ok(`Согласовано блоков: ${planned.length}.`)
}

export function commit(ctx: Context, amend: boolean, add: string[]): Response {
  const state = requireState(ctx)
  const block = currentBlock(state)
  const allowed = amend ? ['committed', 'review-passed'] : ['approved']
  if (!allowed.includes(block.status)) throw new Fail(`Блок ${block.index} в статусе ${block.status}; нужен ${allowed.join(' или ')}.`)
  if (!amend && add.length) throw new Fail('--add работает только вместе с --amend.')
  requireNoOperation(ctx)
  const parent = expectedParent(ctx, state, block)
  const head = git(ctx, ['rev-parse', 'HEAD']).trim()
  // Ветки блока ещё нет, а HEAD — коммит предыдущего блока: создаём её (прерванный переход).
  if (!amend && !branchSha(ctx, block.branch) && head === parent) git(ctx, ['switch', '-q', '-c', block.branch])
  requireBranch(ctx, block)
  if (stagedFiles(ctx).length) throw new Fail('Индекс не пуст: снимите изменения с индекса.')
  if (!amend && parent && head !== parent) throw new Fail(`HEAD должен указывать на ${parent}: в ветке есть посторонние коммиты.`)
  if (amend && block.commitSha && git(ctx, ['rev-parse', 'HEAD']).trim() !== block.commitSha) {
    throw new Fail(`HEAD не совпадает с коммитом блока ${block.commitSha}.`)
  }

  const service = add.filter(path => path === STORE || path.startsWith(`${STORE}/`))
  if (service.length) throw new Fail(`Служебные файлы разбиения не коммитятся: ${service.join(', ')}.`)
  const fresh = [...new Set(add)].filter(path => !blockFiles(block).includes(path))
  const foreign = fresh.filter(path => state.originalFiles.includes(path) || Object.values(state.renames ?? {}).includes(path))
  if (foreign.length) throw new Fail(`Файлы другого блока: ${foreign.join(', ')}.`)

  let paths = withSources(state, blockFiles(block))
  if (amend) {
    const changed = new Set([...list(git(ctx, ['diff', '--name-only', '--no-renames', '-z', 'HEAD'])), ...list(git(ctx, ['ls-files', '--others', '--exclude-standard', '-z']))])
    const unchanged = add.filter(path => !changed.has(path))
    if (unchanged.length) throw new Fail(`Нет изменений в: ${unchanged.join(', ')}.`)
    paths = [...new Set([...paths, ...add])].filter(path => changed.has(path))
    if (!paths.length) throw new Fail('В файлах блока нечего добавить в коммит.')
  }

  try {
    git(ctx, ['add', '-A', '-f', '--', ...paths])
    git(ctx, amend ? ['commit', '-q', '--amend', '--no-edit'] : ['commit', '-q', '-m', block.commitMessage])
  } catch (error) {
    git(ctx, ['reset', '-q'])
    throw error
  }

  if (fresh.length) {
    const kinds = splitKinds(fresh)
    block.files.logic.push(...kinds.logic)
    block.files.assets.push(...kinds.assets)
    state.originalFiles.push(...fresh)
  }
  block.status = 'committed'
  block.commitSha = git(ctx, ['rev-parse', 'HEAD']).trim()
  save(ctx, state)

  const problem = mismatch(ctx, state, block)
  if (problem) return { result: 'partial', ...problem, sha: block.commitSha }
  return ok(`Блок ${block.index} закоммичен.`, { sha: block.commitSha })
}

export function reviewed(ctx: Context): Response {
  const state = requireState(ctx)
  const block = currentBlock(state)
  if (block.status !== 'committed' && block.status !== 'review-passed') throw new Fail(`Блок ${block.index} в статусе ${block.status}; нужен committed или review-passed.`)
  requireBranch(ctx, block)
  const problem = mismatch(ctx, state, block)
  if (problem) throw new Fail(`${problem.message} Исправьте коммит и повторите reviewed.`)
  block.commitSha = git(ctx, ['rev-parse', 'HEAD']).trim()
  block.status = 'review-passed'
  save(ctx, state)
  return ok(`Ревью блока ${block.index} отмечено. Дальше push и PR.`)
}

export function recordPr(ctx: Context, url: string): Response {
  const state = requireState(ctx)
  const block = currentBlock(state)
  if (block.status !== 'review-passed') throw new Fail(`Блок ${block.index} в статусе ${block.status}; нужен review-passed.`)
  if (!/^https?:\/\//.test(url)) throw new Fail('Укажите URL созданного PR.')
  requireBranch(ctx, block)
  if (block.commitSha && git(ctx, ['rev-parse', 'HEAD']).trim() !== block.commitSha) {
    throw new Fail('После ревью в ветке изменились коммиты: внесите правки через commit --amend и повторите ревью.')
  }
  block.status = 'pr-created'
  block.prUrl = url
  block.prTitle = block.commitMessage

  const next = state.blocks.find(item => item.status !== 'pr-created')
  if (next) {
    const sha = branchSha(ctx, next.branch)
    if (sha && sha !== git(ctx, ['rev-parse', 'HEAD']).trim()) throw new Fail(`Ветка ${next.branch} уже существует и расходится с текущей.`)
    git(ctx, sha ? ['switch', '-q', next.branch] : ['switch', '-q', '-c', next.branch])
    save(ctx, state)
    return ok(`PR записан. Активна ветка блока ${next.index}: ${next.branch}.`, { branch: next.branch })
  }

  const pullRequests = state.blocks.map(item => ({ index: item.index, title: item.prTitle, url: item.prUrl, head: item.branch, base: item.baseBranch }))
  rmSync(statePath(ctx, state.sourceBranch), { force: true })
  rmSync(planPath(ctx, state.sourceBranch), { force: true })
  const summary = [
    ...pullRequests.map(pr => `${pr.index}. ${pr.title} — ${pr.url}`),
    '',
    '| # | PR | Head | Base |',
    '|---|---|---|---|',
    ...pullRequests.map(pr => `| ${pr.index} | ${pr.url} | ${pr.head} | ${pr.base} |`),
  ].join('\n')
  return ok(`Разбиение завершено.\n${summary}`, { pullRequests })
}

export function status(ctx: Context): Response {
  const branch = currentBranch(ctx)
  const { state, backup } = findState(ctx, branch)
  if (backup || (!state && branch.endsWith('_backup'))) return ok('Это backup-ветка разбиения, а не рабочая.', { found: false, backup: true })
  if (!state) return ok('Разбиения для текущей ветки нет.', { found: false, backup: false })

  const block = state.blocks.find(item => item.status !== 'pr-created')
  const step = !state.blocks.length ? 'plan'
    : state.blocks.some(item => item.status === 'planned') ? (existsSync(planPath(ctx, state.sourceBranch)) ? 'approve' : 'plan')
    : !block ? 'done'
    : block.status === 'approved' ? 'commit'
    : block.status === 'committed' ? 'review'
    : block.commitSha && branchSha(ctx, block.branch) !== block.commitSha ? 'review-again'
    : 'pr'
  const next = (step === 'review' || step === 'review-again' || step === 'pr') && block && branch !== block.branch ? 'switch' : step
  const created = state.blocks.filter(item => item.status === 'pr-created').length
  const data: Record<string, unknown> = {
    found: true,
    next,
    block: block?.index ?? null,
    branch: block?.branch ?? null,
    pullRequests: `${created}/${state.blocks.length}`,
    unassigned: state.unassignedFiles.length,
    planPath: next === 'approve' ? planPath(ctx, state.sourceBranch) : null,
  }
  if (next === 'pr' && block) {
    const remote = ctx.run('git', ['remote', 'get-url', 'origin'], { cwd: ctx.root })
    const hasGh = ctx.run('gh', ['--version'], { cwd: ctx.root }).code === 0
    data.pr = {
      route: prRoute(remote.code === 0 ? remote.stdout.trim() : '', Boolean(ctx.env.FORGEJO_TOKEN), hasGh),
      base: block.baseBranch,
      head: block.branch,
      title: block.commitMessage,
    }
  }
  const pr = data.pr ? ` PR: ${JSON.stringify(data.pr)}` : ''
  return ok(`Следующий шаг: ${next}. Блок: ${block?.index ?? '—'} (${block?.branch ?? '—'}). PR: ${data.pullRequests}.${pr}`, data)
}
