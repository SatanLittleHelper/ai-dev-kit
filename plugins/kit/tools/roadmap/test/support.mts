import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { addLaunches, launchesFile } from '../src/launches.mts'
import type { Launch } from '../src/launches.mts'
import { fileURLToPath } from 'node:url'
import { run } from '../../flow/cli/run.mts'
import { STAGE_NAMES } from '../../flow/src/stages.mts'
import { processRunner } from '../src/git.mts'
import type { RoadmapState, RunResult, Runner, StateStep } from '../src/types.mts'

export const tempDir = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'roadmap-')))

export function write(root: string, rel: string, text: string): string {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
  return join(root, rel)
}

export const read = (root: string, rel: string): string => readFileSync(join(root, rel), 'utf8')

export const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

export function tempRepo(branch = 'main'): string {
  const root = tempDir()
  git(root, 'init', '-q', '-b', branch)
  git(root, 'config', 'user.email', 't@example.com')
  git(root, 'config', 'user.name', 'T')
  return root
}

export function commitAll(root: string, message = 'c'): void {
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', message)
}

// Клон с настоящим origin (bare-репозиторием); основная ветка называется trunk, чтобы имя не было зашито.
export function repoWithOrigin(branch = 'trunk'): { origin: string; work: string } {
  const origin = tempDir()
  git(origin, 'init', '-q', '--bare', '-b', branch)
  const work = tempRepo(branch)
  git(work, 'remote', 'add', 'origin', origin)
  return { origin, work }
}

export const pushAll = (work: string, branch = 'trunk'): void => {
  git(work, 'push', '-q', '-u', 'origin', branch)
  git(work, 'remote', 'set-head', 'origin', branch)
}

const FEAT_STATE = 'docs/feat/roadmap-state.json'

// PR-ветка: настоящий коммит с правкой состояния на origin; base — ветка, от которой она отходит.
export function prBranch(work: string, branch: string, steps: StateStep[], base = 'trunk'): void {
  git(work, 'switch', '-q', '-c', branch, base)
  write(work, FEAT_STATE, stateJson(steps))
  commitAll(work, branch)
  git(work, 'push', '-q', 'origin', branch)
  git(work, 'switch', '-q', 'trunk')
}

export const stepState = (id: string, over: Partial<StateStep> = {}): StateStep => ({
  id, title: id, ticket: 'TBD', dependsOn: [], estimate: { manual: { min: 1, max: 2 }, agent: { min: 0.5, max: 1 }, basis: 'initial', actualDays: null },
  stepFolder: null, status: 'not-started', specPath: null, testPlanPath: null, planPath: null, ...over,
})

export const stateJson = (steps: StateStep[], feature = 'feat'): string => `${JSON.stringify({ feature, roadmapPath: `docs/${feature}/2026-01-01-${feature}-roadmap.md`, updatedAt: '2026-01-01T00:00:00.000Z', steps } satisfies RoadmapState, null, 2)}\n`

// Шаг в строке роадмапа: stepLine('A1', { est: '1–2д / agent: 0.5–1д', depends: ['A0'] }).
export function stepLine(id: string, o: { checked?: boolean; title?: string; est?: string; depends?: string[]; jira?: string; touches?: string[] } = {}): string {
  const tags = [`(Jira: ${o.jira ?? 'TBD'})`, ...(o.est ? [`(est: ${o.est})`] : []), ...(o.depends ? [`(depends: ${o.depends.join(', ')})`] : []), ...(o.touches ? [`(touches: ${o.touches.join(', ')})`] : [])]
  return `- [${o.checked ? 'x' : ' '}] ${id} — ${o.title ?? id} ${tags.join(' ')}`
}

export const roadmapMd = (...lines: string[]): string => `# Роадмап: feat\n\n## Задачи\n\n${lines.join('\n')}\n`

// Runner: git выполняется по-настоящему (кроме get-url при заданном remote), остальные команды отдают заранее заданные ответы и записываются в calls.
export const GITHUB = 'https://github.com/o/r.git'
export const FORGE = 'https://forge.example/o/r.git'

// remote подменяет только ответ `git remote get-url origin` (так провайдер выбирается штатным путём); fetch и остальное идут на настоящий origin.
export function hostRunner(handlers: { gh?: (args: string[]) => RunResult; node?: (args: string[]) => RunResult } = {}, remote?: string): { run: Runner; calls: { command: string; args: string[] }[] } {
  const calls: { command: string; args: string[] }[] = []
  const run: Runner = (command, args, options) => {
    calls.push({ command, args })
    if (command === 'git' && remote && args.join(' ') === 'remote get-url origin') return { code: 0, stdout: `${remote}\n`, stderr: '' }
    if (command === 'git') {
      const result = spawnSync('git', args, { cwd: options?.cwd, encoding: 'utf8' })
      return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
    }
    const handler = command === 'gh' ? handlers.gh : handlers.node
    return handler ? handler(args) : { code: 127, stdout: '', stderr: `${command}: не найден` }
  }
  return { run, calls }
}

export const okJson = (value: unknown): RunResult => ({ code: 0, stdout: JSON.stringify(value), stderr: '' })

export interface Pr { number: number; head: string; base?: string; files?: string[] }

export const ghPrs = (prs: Pr[]) => (args: string[]): RunResult => args.includes('list')
  ? okJson(prs.map(p => ({ number: p.number, title: `PR ${p.number}`, headRefName: p.head, baseRefName: p.base ?? 'trunk', url: `https://github.com/o/r/pull/${p.number}`, files: (p.files ?? [FEAT_STATE]).map(path => ({ path })) })))
  : { code: 1, stdout: '', stderr: 'неожиданный вызов' }

const FLOW_CLI = fileURLToPath(new URL('../../flow/cli/main.mts', import.meta.url))

export const PLAN_TEXT = '# План\nшаги плана\n'
export const TESTS_TEXT = '# Тесты\nкейсы\n'
export const sha = (text: string): string => createHash('sha256').update(text).digest('hex')
const FOLDER = 'docs/rm/steps/b1/'
export const PLAN = `${FOLDER}2026-12-02-KEY-7-b1.md`
export const TESTS = `${FOLDER}2026-12-02-KEY-7-b1-tests.md`

// Репозиторий с роадмапом rm: B1 (тикет KEY-7, implemented, план и тест-план в своей папке) и B2 (зависит от B1).
// combinedPlan: flow знает только совмещённый план (в ответах taskWith без tests), а в состоянии и на диске остался устаревший тест-план.
// Оценки заданы явно: B1 и B2 — 1–2д / agent 1–2д; после закрытия B1 остаток — только B2.
export function closeRepo(options: { combinedPlan?: boolean; noEstimate?: boolean; withOrigin?: boolean; otherRoadmap?: boolean; status?: StateStep['status'] } = {}) {
  const made = options.withOrigin ? repoWithOrigin() : { work: tempRepo() }
  const root = made.work
  const est = '1–2д / agent: 1–2д'
  write(root, 'docs/rm/2026-12-01-rm-roadmap.md', `${roadmapMd(
    stepLine('B1', { jira: 'KEY-7', ...(options.noEstimate ? {} : { est }) }),
    stepLine('B2', { est, depends: ['B1'] }),
  )}\n## Оценка\n\n| Показатель | Вручную | С агентом |\n|---|---|---|\n| Сумма по шагам | 2–4д | 2–4д |\n| Критический путь (depends) | 2–4д | 2–4д |\n| Осталось (незакрытые шаги) | 2–4д | 2–4д |\n`)
  write(root, PLAN, PLAN_TEXT)
  write(root, TESTS, TESTS_TEXT) // при combinedPlan файл остаётся на диске как «старый тест-план», но flow о нём не знает
  write(root, `${FOLDER}2026-12-02-b1-design.md`, '# Дизайн\n')
  write(root, 'docs/rm/steps/b2/2026-12-02-b2-design.md', '# Дизайн B2\n')
  write(root, 'docs/rm/roadmap-state.json', stateJson([
    stepState('B1', { ticket: 'KEY-7', status: options.status ?? 'implemented', stepFolder: FOLDER, planPath: PLAN, testPlanPath: TESTS, estimate: options.noEstimate ? null : { manual: { min: 1, max: 2 }, agent: { min: 1, max: 2 }, basis: 'initial', actualDays: null } }),
    stepState('B2', { dependsOn: ['B1'], stepFolder: 'docs/rm/steps/b2/', estimate: { manual: { min: 1, max: 2 }, agent: { min: 1, max: 2 }, basis: 'initial', actualDays: null } }),
  ], 'rm').replace('docs/rm/2026-01-01-rm-roadmap.md', 'docs/rm/2026-12-01-rm-roadmap.md'))
  if (options.otherRoadmap) {
    write(root, 'docs/other/2026-12-01-other-roadmap.md', roadmapMd(stepLine('O1')))
    write(root, 'docs/other/roadmap-state.json', stateJson([stepState('O1')], 'other'))
  }
  commitAll(root)
  if (options.withOrigin) pushAll(root)
  return { root, hashes: { plan: sha(PLAN_TEXT), tests: sha(TESTS_TEXT) } }
}

// Настоящая задача flow для шага B1: все стадии до review закрыты, документы зарегистрированы с хешами файлов на диске, pr ожидает.
export function realFlowTask(root: string): void {
  const stage = (name: string, evidence?: string) => ({ name, status: name === 'pr' ? 'pending' : 'done', ...(evidence ? { evidence, hash: sha(readFileSync(join(root, evidence), 'utf8')) } : {}) })
  const stages = ['ticket', 'in-progress', 'spec', 'test-plan', 'plan', 'implement', 'simplify', 'check', 'local-test', 'review', 'pr'].map(name =>
    stage(name, name === 'spec' ? 'docs/rm/steps/b1/2026-12-02-b1-design.md' : name === 'test-plan' ? TESTS : name === 'plan' ? PLAN : undefined))
  mkdirSync(join(root, 'tmp/flow'), { recursive: true })
  writeFileSync(join(root, 'tmp/flow/KEY-7.json'), JSON.stringify({ id: 'KEY-7', stepDir: 'docs/rm/steps/b1', stages, history: [{ at: '2026-12-01T10:00:00.000Z', event: 'start' }, { at: '2026-12-01T11:00:00.000Z', event: 'done', stage: 'review' }] }))
}
export function runFlow(root: string, argv: string[]): { result: string; reason?: string } {
  const result = spawnSync(process.execPath, [FLOW_CLI, ...argv], { cwd: root, encoding: 'utf8' })
  assert.ifError(result.error)
  assert.ok(result.stdout, result.stderr)
  return JSON.parse(result.stdout)
}

// flow done pr в этом же процессе с подменным prLookup (как в тестах A0): сеть не нужна, обращения к PR считаются.
export function flowDonePr(root: string, id: string, asked: { count: number }): { result: string; reason?: string } {
  let text = ''
  const url = 'https://forge.example/o/r/pulls/7'
  const prLookup = () => { asked.count += 1; return { state: 'open' as const, merged: false, headRef: git(root, 'rev-parse', '--abbrev-ref', 'HEAD'), fromFork: false, url } }
  run(['done', 'pr', '--task', id, '--evidence', url], { cwd: root, prLookup, out: chunk => { text += chunk } })
  return JSON.parse(text)
}

export const stateOf = (root: string, slug = 'rm'): RoadmapState => JSON.parse(read(root, `docs/${slug}/roadmap-state.json`))
export function stepIn(root: string, id: string, slug = 'rm'): StateStep {
  const step = stateOf(root, slug).steps.find(candidate => candidate.id === id)
  assert.ok(step, `шаг ${id} отсутствует в состоянии`)
  return step
}

export const taskWith = (hashes: { plan?: string; tests?: string }, over: object = {}) => ({
  found: true, id: 'KEY-7', closeReady: true,
  documents: { plan: { path: PLAN, hash: hashes.plan }, ...(hashes.tests ? { testPlan: { path: TESTS, hash: hashes.tests } } : {}) }, ...over,
})
export const okTime = (days: number, task: object, extra: object = {}) => ({ result: 'ok', hours: days * 6, days, gapHours: 3, approximate: true, intervals: { counted: 2, skipped: 0 }, task, ...extra })


// Заглушка раннера: подменяет только `flow time` (ответ ищется по «папка|gap»); остальные команды, включая другие команды flow и git, выполняются по-настоящему.
export function flowStub(replies: { default: object; [key: string]: object }): Runner & { calls: string[][] } {
  const real = hostRunner().run
  const calls: string[][] = []
  const stub = ((command: string, args: string[], options?: { cwd?: string }) => {
    if (args[0]?.endsWith('/flow/cli/main.mts') && args[1] === 'time') {
      calls.push(args)
      const dir = args[args.indexOf('--step-dir') + 1]
      const gap = args.includes('--gap') ? args[args.indexOf('--gap') + 1] : ''
      const reply = (replies[`${dir}|${gap}`] ?? replies.default) as { result?: string; rawCode?: number }
      return { code: reply.rawCode ?? (reply.result === 'ok' ? 0 : 1), stdout: JSON.stringify(reply), stderr: '' } // реальные коды flow: ok — 0, blocked — 1
    }
    return command === 'git' ? real(command, args, options) : processRunner(process.env)(command, args, options)
  }) as Runner & { calls: string[][] }
  stub.calls = calls
  return stub
}

// Хеши всех файлов репозитория (кроме .git), список sparse-checkout и маркер изоляции: для проверок «ничего не изменилось».
export function snapshot(root: string): string {
  const files: string[] = []
  // lstat: ссылки не разыменовываются, фиксируются тип и цель (битая ссылка не ломает снимок); рекурсивно обходятся только обычные каталоги
  const walk = (dir: string): void => readdirSync(dir).forEach(name => {
    if (name === '.git') return
    const path = join(dir, name)
    const info = lstatSync(path)
    const rel = path.slice(root.length)
    if (info.isSymbolicLink()) files.push(`${rel}->${readlinkSync(path)}`)
    else if (info.isDirectory()) walk(path)
    else files.push(`${rel}:${sha(readFileSync(path, 'utf8'))}`)
  })
  walk(root)
  const sparse = spawnSync('git', ['sparse-checkout', 'list'], { cwd: root, encoding: 'utf8' }).stdout
  const marker = join(git(root, 'rev-parse', '--absolute-git-dir'), 'roadmap-isolation')
  return JSON.stringify({ files: files.sort(), sparse, marker: existsSync(marker) ? readFileSync(marker, 'utf8') : null })
}

type FinishScenario = 'staged-edit' | 'head-changed-worktree-restored' | 'open-step' | 'branch-without-origin-commit'
  | 'subtree-differs' | 'dirty-tree' | 'foreign-file' | 'untracked-file' | 'partially-removed'

interface FinishTask {
  id: string
  stepDir: string
  finished: boolean | 'skipped-pr'
}

interface FinishFixture {
  lagging?: boolean
  behindOrigin?: boolean
  scenario?: FinishScenario
  tasks?: readonly FinishTask[]
}

export function finishRepo({ lagging, behindOrigin, scenario, tasks = [] }: FinishFixture = {}): { work: string; origin: string } {
  const { work, origin } = repoWithOrigin()
  const md = 'docs/rm/2026-12-01-rm-roadmap.md'
  const state = 'docs/rm/roadmap-state.json'
  const designB1 = 'docs/rm/steps/b1/2026-12-02-b1-design.md'
  const designB2 = 'docs/rm/steps/b2/2026-12-02-b2-design.md'
  function writeRoadmap(lastClosed: boolean): void {
    write(work, md, roadmapMd(stepLine('B0', { checked: true }), stepLine('B1', { checked: true }), stepLine('B2', { checked: lastClosed })))
    write(work, state, stateJson([
      stepState('B0', { status: 'closed', estimate: null }),
      stepState('B1', { status: 'closed', stepFolder: 'docs/rm/steps/b1/', specPath: designB1 }),
      stepState('B2', { status: lastClosed ? 'closed' : 'implemented', stepFolder: 'docs/rm/steps/b2/', specPath: designB2 }),
    ], 'rm').replace('docs/rm/2026-01-01-rm-roadmap.md', md))
  }

  write(work, '.gitignore', 'tmp/\n')
  write(work, 'outside.txt', 'Файл вне роадмапа\n')
  write(work, designB1, 'Дизайн B1\n')
  write(work, designB2, 'Дизайн B2\n')
  if (scenario === 'foreign-file') write(work, 'docs/rm/foreign.txt', 'Посторонний файл\n')
  writeRoadmap(!lagging && scenario !== 'open-step')
  commitAll(work)
  pushAll(work)

  if (lagging) {
    const previous = git(work, 'rev-parse', 'HEAD')
    writeRoadmap(true)
    commitAll(work, 'Закрыть B2')
    pushAll(work)
    git(work, 'update-ref', 'refs/remotes/origin/trunk', previous)
  }
  if (behindOrigin || scenario === 'branch-without-origin-commit') {
    const other = tempDir()
    git(other, 'clone', '-q', origin, '.')
    git(other, 'config', 'user.email', 't@example.com')
    git(other, 'config', 'user.name', 'T')
    write(other, 'outside.txt', 'Изменено в origin\n')
    commitAll(other)
    git(other, 'push', '-q', 'origin', 'trunk')
  }
  if (scenario === 'staged-edit') {
    const original = read(work, designB1)
    write(work, designB1, 'Изменено в индексе\n')
    git(work, 'add', '--', designB1)
    write(work, designB1, original)
  }
  if (scenario === 'subtree-differs' || scenario === 'head-changed-worktree-restored') {
    const original = read(work, md)
    write(work, md, original + '\nПравка в HEAD\n')
    commitAll(work)
    if (scenario === 'head-changed-worktree-restored') write(work, md, original)
  }
  if (scenario === 'dirty-tree') write(work, 'outside.txt', 'Локальная правка\n')
  if (scenario === 'untracked-file') write(work, 'docs/rm/untracked.txt', 'Неотслеживаемый файл\n')
  if (scenario === 'partially-removed') rmSync(join(work, designB1))

  for (const { id, stepDir, finished } of tasks) {
    const stages = STAGE_NAMES.map(name => ({
      name,
      status: name !== 'pr' || finished === true ? 'done' : finished === 'skipped-pr' ? 'skipped' : 'pending',
    }))
    write(work, `tmp/flow/${id}.json`, JSON.stringify({ id, stepDir, stages }))
  }
  return { work, origin }
}

export const snapshotWithRefs = (root: string): string =>
  JSON.stringify([snapshot(root), git(root, 'for-each-ref'), git(root, 'status', '--porcelain')])

export const estimateOf = (manual: [number, number], agent: [number, number]): StateStep['estimate'] =>
  ({ manual: { min: manual[0], max: manual[1] }, agent: { min: agent[0], max: agent[1] }, basis: 'initial', actualDays: null })

// Шаг 1 закрыт, 2–4 независимы, 5 зависит от 2, 3, 4: сумма 8–13д / 4.5–8д, осталось 7–11д / 4–7д, критический путь 4 → 5 (4–6д / 2.5–4д).
export const TOTALS_STEP_LINES = [
  stepLine('1', { checked: true, est: '1–2д / agent: 0.5–1д' }),
  stepLine('2', { est: '2–3д / agent: 1–2д' }),
  stepLine('3', { est: '1–2д / agent: 0.5–1д' }),
  stepLine('4', { est: '3–4д / agent: 2–3д' }),
  stepLine('5', { est: '1–2д / agent: 0.5–1д', depends: ['2', '3', '4'] }),
]
export const TOTALS_STATE_STEPS = [
  stepState('1', { status: 'closed', estimate: estimateOf([1, 2], [0.5, 1]) }),
  stepState('2', { estimate: estimateOf([2, 3], [1, 2]) }),
  stepState('3', { estimate: estimateOf([1, 2], [0.5, 1]) }),
  stepState('4', { estimate: estimateOf([3, 4], [2, 3]) }),
  stepState('5', { dependsOn: ['2', '3', '4'], estimate: estimateOf([1, 2], [0.5, 1]) }),
]

export interface LaunchStep { id: string; jira?: string; touches?: string[]; checked?: boolean; depends?: string[]; status?: StateStep['status'] }

const LAUNCH_EST = '1–2д / agent: 0.5–1д'

function launchFiles(work: string, slug: string, steps: LaunchStep[]): void {
  const md = `docs/${slug}/2026-12-01-${slug}-roadmap.md`
  write(work, md, roadmapMd(...steps.map(step => stepLine(step.id, { checked: step.checked, jira: step.jira ?? `KEY-${step.id}`, est: LAUNCH_EST, depends: step.depends, touches: step.touches }))))
  write(work, `docs/${slug}/roadmap-state.json`, stateJson(steps.map(step => stepState(step.id, {
    ticket: step.jira ?? `KEY-${step.id}`, dependsOn: step.depends ?? [], status: step.status ?? (step.checked ? 'closed' : 'not-started'),
  })), slug).replace(`docs/${slug}/2026-01-01-${slug}-roadmap.md`, md))
}

// Репозиторий и origin лежат в уникальном каталоге-родителе: соседние worktree (repo-rm-1, orca-rm-1, linked) не пересекаются между тестами.
function repoUnder(parent: string, branch = 'trunk'): { work: string; origin: string } {
  const origin = join(parent, 'origin.git')
  const work = join(parent, 'repo')
  mkdirSync(origin)
  mkdirSync(work)
  git(origin, 'init', '-q', '--bare', '-b', branch)
  git(work, 'init', '-q', '-b', branch)
  git(work, 'config', 'user.email', 't@example.com')
  git(work, 'config', 'user.name', 'T')
  git(work, 'remote', 'add', 'origin', origin)
  return { work, origin }
}

// Репозиторий с origin и роадмапом rm (шаги KEY-<id>); more — другие роадмапы под своими слагами.
export function launchRepo(steps: LaunchStep[], more: Record<string, LaunchStep[]> = {}): { work: string; origin: string } {
  const { work, origin } = repoUnder(tempDir())
  launchFiles(work, 'rm', steps)
  for (const [slug, list] of Object.entries(more)) launchFiles(work, slug, list)
  commitAll(work, 'init')
  pushAll(work)
  return { work, origin }
}

export interface RunnerCall { command: string; args: string[]; cwd?: string }

// git выполняется по-настоящему (git подменяет отдельные вызовы), gh отдаёт пустой список PR, orca — только по заданной заглушке.
export function launchRunner(over: {
  orca?: (args: string[]) => RunResult | undefined
  git?: (args: string[], cwd?: string) => RunResult | undefined
  gh?: (args: string[]) => RunResult
} = {}): { run: Runner; calls: RunnerCall[] } {
  const calls: RunnerCall[] = []
  const run: Runner = (command, args, options) => {
    calls.push({ command, args, cwd: options?.cwd })
    if (command === 'git') {
      if (args.join(' ') === 'remote get-url origin') return { code: 0, stdout: `${GITHUB}\n`, stderr: '' }
      const fake = over.git?.(args, options?.cwd)
      if (fake) return fake
      const result = spawnSync('git', args, { cwd: options?.cwd, encoding: 'utf8' })
      return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
    }
    if (command === 'gh') return (over.gh ?? (() => okJson([])))(args)
    if (command === 'orca') return over.orca?.(args) ?? { code: 127, stdout: '', stderr: 'orca: не найден' }
    return { code: 127, stdout: '', stderr: `${command}: не найден` }
  }
  return { run, calls }
}

export const flagValue = (args: string[], name: string): string | undefined => {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

// Заглушка Orca: status/repo list/agent installed/worktree create/rm. create по умолчанию создаёт настоящий worktree; rm, как в справке Orca, ветку не удаляет — её удаляет откат launch.
export function orcaStub(repo: string, over: { reachable?: boolean; repos?: string[]; create?: (args: string[]) => RunResult; failAgentFor?: string[] } = {}): (args: string[]) => RunResult | undefined {
  return args => {
    const [group, action] = args
    if (group === 'status') return over.reachable === false ? { code: 1, stdout: '', stderr: 'Orca не запущена' } : okJson({ ok: true, result: { runtime: { reachable: true } } })
    if (group === 'repo' && action === 'list') return okJson({ ok: true, result: { repos: (over.repos ?? [repo]).map(path => ({ path })) } })
    if (group === 'agent' && action === 'installed') return okJson({ ok: true, result: { agents: ['claude', 'codex', 'opencode2'].map(id => ({ id })) } })
    if (group === 'worktree' && action === 'create') return (over.create ?? orcaCreate(repo))(args)
    if (group === 'agent' && action === 'launch') {
      const path = (flagValue(args, '--worktree') ?? '').replace(/^path:/, '')
      if ((over.failAgentFor ?? []).some(id => path.endsWith(`-rm-${id}`))) return { code: 1, stdout: '', stderr: 'агент не стартовал' }
      return okJson({ ok: true, result: { launch: { outcome: { kind: 'terminal', handle: `s-${basename(path)}` } } } })
    }
    if (group === 'worktree' && action === 'rm') {
      const path = (flagValue(args, '--worktree') ?? '').replace(/^path:/, '')
      spawnSync('git', ['worktree', 'remove', '--force', path], { cwd: repo })
      return okJson({ ok: true, result: {} })
    }
    return undefined
  }
}

// Ответ create: настоящий git worktree рядом с репозиторием; suffix имитирует занятое имя ветки, missing — успех без каталога.
export function orcaCreate(repo: string, options: { suffix?: string; missing?: boolean } = {}): (args: string[]) => RunResult {
  return args => {
    const name = flagValue(args, '--name') ?? 'x'
    const branch = `${flagValue(args, '--branch')}${options.suffix ?? ''}`
    const path = join(dirname(repo), `orca-${name}`)
    if (!options.missing) {
      const base = (flagValue(args, '--base-branch') ?? 'origin/trunk').replace(/^origin\//, '')
      execFileSync('git', ['worktree', 'add', '-q', path, '-b', branch, `refs/remotes/origin/${base}`], { cwd: repo })
    }
    return okJson({ ok: true, result: { worktree: { path, branch: `refs/heads/${branch}` } } })
  }
}

// PR-ветка: настоящий коммит с состоянием роадмапа slug на origin.
export function inFlightPr(work: string, branch: string, steps: StateStep[], slug = 'rm'): void {
  git(work, 'switch', '-q', '-c', branch)
  write(work, `docs/${slug}/roadmap-state.json`, stateJson(steps, slug))
  commitAll(work, branch)
  git(work, 'push', '-q', 'origin', branch)
  git(work, 'switch', '-q', 'trunk')
}

// Настоящий worktree рядом с основным чекаутом на ветке branch от origin/trunk.
export function addWorktree(work: string, branch: string): string {
  const path = join(dirname(work), `${basename(work)}-${branch}`)
  git(work, 'worktree', 'add', '-q', path, '-b', branch, 'origin/trunk')
  return path
}

export function recordLaunch(work: string, entry: Partial<Launch> & { id: string; branch: string }, roadmap = 'rm'): void {
  addLaunches(launchesFile(processRunner(process.env), work), [{ roadmap, path: join(dirname(work), `${basename(work)}-wt`), backend: 'git', launchedAt: '2026-12-11T10:00:00.000Z', ...entry }])
}
