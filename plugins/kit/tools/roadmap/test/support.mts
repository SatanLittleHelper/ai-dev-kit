import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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

export const stepState = (id: string, over: Partial<StateStep> = {}): StateStep => ({
  id, title: id, ticket: 'TBD', dependsOn: [], estimate: { manual: { min: 1, max: 2 }, agent: { min: 0.5, max: 1 }, basis: 'initial', actualDays: null },
  stepFolder: null, status: 'not-started', specPath: null, testPlanPath: null, planPath: null, ...over,
})

export const stateJson = (steps: StateStep[], feature = 'feat'): string => `${JSON.stringify({ feature, roadmapPath: `docs/${feature}/2026-01-01-${feature}-roadmap.md`, updatedAt: '2026-01-01T00:00:00.000Z', steps } satisfies RoadmapState, null, 2)}\n`

// Шаг в строке роадмапа: stepLine('A1', { est: '1–2д / agent: 0.5–1д', depends: ['A0'] }).
export function stepLine(id: string, o: { checked?: boolean; title?: string; est?: string; depends?: string[]; jira?: string } = {}): string {
  const tags = [`(Jira: ${o.jira ?? 'TBD'})`, ...(o.est ? [`(est: ${o.est})`] : []), ...(o.depends ? [`(depends: ${o.depends.join(', ')})`] : [])]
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
