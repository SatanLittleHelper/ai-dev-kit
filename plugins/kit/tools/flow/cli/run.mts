import { spawnSync } from 'node:child_process'
import { parallelCommand } from '../src/parallel/command.mts'
import { defaultGit } from '../src/parallel/git.mts'
import { statusLine, statuslineArgs } from '../src/statusline.mts'
import { loadTask } from '../src/task-access.mts'
import { guard, GUARD_EVENTS } from '../src/guard.mts'
import type { GuardEvent } from '../src/guard.mts'
import { doneStage } from '../src/done.mts'
import type { PrLookup } from '../src/pr.mts'
import { exitCode, renderJson, renderText } from '../src/format.mts'
import { forgetTasks } from '../src/forget.mts'
import { timeOf } from '../src/time.mts'
import { getStatus, skipStage, startTask } from '../src/flow.mts'
import { syncDrift } from '../src/drift.mts'
import { restartStage } from '../src/restart.mts'
import { recoverPlan } from '../src/recover-plan.mts'
import { resetMissing } from '../src/reset-missing.mts'
import { upgradeTask } from '../src/upgrade.mts'
import { nextPackage } from '../src/next.mts'
import type { JiraTransition } from '../src/jira-transition.mts'
import type { JiraComment } from '../src/handoff.mts'
import { validateDraft } from '../src/validate.mts'
import { defaultRunners } from '../src/runners.mts'
import type { Runners } from '../src/runners.mts'
import { submitDraft } from '../src/submit.mts'
import { waitForDecision } from '../src/wait.mts'
import { blocked } from '../src/responses.mts'
import { takeRoadmapWarnings } from '../src/roadmap-sync.mts'
import { repositoryRoot } from '../src/root.mts'
import type { FlowOutput, FlowResponse } from '../src/types.mts'
import { parseArgs } from './args.mts'
import type { ParsedArgs } from './args.mts'
import { keyFromText } from '../../shared/activity.mts'

export interface Io {
  cwd: string
  mark?(key: string): void
  prLookup?: PrLookup
  now?(): Date
  out(text: string): void
  write?(text: string): void
  runners?: Runners
  jiraTransition?: JiraTransition
  jiraComment?: JiraComment
  sleep?(ms: number): void
  exec?(command: string, cwd: string): { code: number }
  git?(args: string[]): string
}

const COMMANDS = ['usage', 'start', 'status', 'time', 'forget', 'skip', 'sync', 'restart', 'reset-missing', 'recover-plan', 'upgrade', 'next', 'validate', 'submit', 'wait', 'done', 'guard', 'statusline', 'parallel']

// Команды, принимающие один позиционный аргумент: ключ, стадия или событие.
const POSITIONAL_COMMANDS = ['start', 'skip', 'restart', 'reset-missing', 'done', 'guard', 'parallel']

// Вывод проверяемой команды уходит в stderr: stdout занят JSON-ответом flow.
const defaultExec = (command: string, cwd: string): { code: number } => ({ code: spawnSync('sh', ['-c', command], { cwd, stdio: ['ignore', 2, 2] }).status ?? 1 })

function execute(args: ParsedArgs, io: Io, now: Date): FlowResponse {
  const { cwd } = io
  if (args.error) return blocked(args.error)
  if (args.check && args.command !== 'forget') return blocked('Флаг --check поддерживается только командой forget.')
  if (args.gap !== undefined && args.command !== 'time') return blocked('Флаг --gap поддерживается только командой time.')
  if (args.confirmJira && args.command !== 'next') return blocked('Флаг --confirm-jira поддерживается только командой next.')
  if (args.noDryRun && args.command !== 'next' && args.command !== 'done') return blocked('Флаг --no-dry-run поддерживается только командами next и done.')
  if (args.stage !== undefined && args.command !== 'next') return blocked('Флаг --stage поддерживается только командой next.')
  if (args.type !== undefined && args.command !== 'start') return blocked('Флаг --type поддерживается только командой start.')
  if (args.commentState && args.command !== 'next') return blocked('Флаги --comment-posted и --comment-missing поддерживаются только командой next.')
  if (args.noSubagents && args.command !== 'next') return blocked('Флаг --no-subagents поддерживается только командой next.')
  if (args.confirmJira && !args.task) return blocked('Для --confirm-jira укажите явный ключ через --task.')

  const maxPositional = args.command === 'parallel' ? 3 : POSITIONAL_COMMANDS.includes(args.command ?? '') ? 1 : 0
  if (args.positional.length > maxPositional) return blocked(`Лишний аргумент «${args.positional[maxPositional]}».`)

  if (!args.command || !COMMANDS.includes(args.command)) return blocked(`Неизвестная команда «${args.command ?? ''}». Доступны: ${COMMANDS.join(', ')}.`)

  const timeoutMs = args.timeout === undefined ? undefined : Number(args.timeout) * 60_000
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 0 || args.timeout?.trim() === '')) return blocked('--timeout — неотрицательное число минут.')

  const root = repositoryRoot(cwd)
  if (root === null) return blocked('Не git-репозиторий: запустите команду внутри репозитория.')

  const [first] = args.positional
  switch (args.command) {
    case 'usage': {
      const loaded = loadTask({ root, id: args.task })
      if (!('state' in loaded)) return loaded.response
      const runner = (io.runners ?? defaultRunners).review
      const entries = Object.entries(loaded.state.reviews ?? {}).map(([stage, review]) => {
        try {
          return [stage, runner.usage?.({ draft: review.draft, cwd: root }) ?? null]
        } catch {
          return [stage, null]
        }
      })
      if (args.byStage && !args.sessionLog) return blocked('--by-stage требует --session-log <путь к логу сессии основного чата>.')
      try {
        if (args.byStage) {
          const history = loaded.state.history ?? []
          const byStage = history.slice(1).map((entry, index) => {
            const since = history[index]!.at
            const main = runner.sessionUsage?.({ cwd: root, sessionLog: args.sessionLog!, since, until: entry.at })?.main ?? null
            return { stage: entry.stage ?? null, event: entry.event, since, until: entry.at, minutes: Math.round((Date.parse(entry.at) - Date.parse(since)) / 6000) / 10, main }
          })
          return { result: 'ok', task: loaded.state.id, usage: Object.fromEntries(entries), main: null, byStage }
        }
        const main = args.sessionLog ? runner.sessionUsage?.({ cwd: root, sessionLog: args.sessionLog, since: args.since, until: args.until })?.main ?? null : null
        return { result: 'ok', task: loaded.state.id, usage: Object.fromEntries(entries), main }
      } catch (error) {
        return blocked((error as Error).message)
      }
    }
    case 'start': return startTask({ root, id: first, noTracker: args.noTracker, stepDir: args.stepDir, type: args.type, reason: args.reason })
    case 'time': return timeOf({ root, id: args.task, stepDir: args.stepDir, gapHours: args.gap === undefined ? undefined : Number(args.gap) })
    case 'forget': return args.stepDir?.trim() ? forgetTasks({ root, stepDir: args.stepDir, check: args.check }) : blocked('Укажите --step-dir.')
    case 'skip': return skipStage({ root, id: args.task, stage: first ?? '', reason: args.reason })
    case 'sync': return syncDrift({ root, id: args.task })
    case 'restart': return restartStage({ root, id: args.task, stage: first ?? '', reason: args.reason, now })
    case 'recover-plan': return recoverPlan({ root, id: args.task })
    case 'reset-missing': return resetMissing({ root, id: args.task, stage: first ?? '', evidence: args.evidence, reason: args.reason, now })
    case 'upgrade': return upgradeTask({ root, id: args.task, reason: args.reason })
    case 'next': return nextPackage({
      stage: args.stage, root, id: args.task, now, jiraTransition: io.jiraTransition, jiraComment: io.jiraComment, commentState: args.commentState, confirmJira: args.confirmJira, noDryRun: args.noDryRun, method: args.method, agent: args.agent, noSubagents: args.noSubagents,
    })
    case 'validate': return validateDraft({ root, id: args.task, draft: args.draft, cwd })
    case 'done': return doneStage({ root, cwd, id: args.task, stage: first ?? '', evidence: args.evidence, prLookup: io.prLookup, jiraTransition: io.jiraTransition, noDryRun: args.noDryRun, git: io.git })
    case 'guard':
      if (!first || !(GUARD_EVENTS as readonly string[]).includes(first)) return blocked(`Укажите событие: ${GUARD_EVENTS.join(', ')}.`)
      return guard({ root, event: first as GuardEvent, branch: args.branch, stopActive: args.stopActive })
    case 'parallel': return parallelCommand({ root, id: args.task, positional: args.positional, args, exec: io.exec ?? defaultExec, git: io.git ?? defaultGit(root), now })
    case 'submit': return submitDraft({ root, cwd, id: args.task, draft: args.draft, runners: io.runners ?? defaultRunners, now, agent: args.agent })
    case 'wait': return waitForDecision({ root, id: args.task, timeoutMs, sleep: io.sleep, runners: io.runners ?? defaultRunners, now })
    default: return getStatus({ root, id: args.task })
  }
}

export function run(argv: string[], io: Io): number {
  const args = parseArgs(argv)
  if (args.command === 'statusline') {
    const options = args.error ? null : statuslineArgs(argv)
    const root = options ? repositoryRoot(io.cwd) : null
    ;(io.write ?? io.out)(options && root !== null ? statusLine({ root, id: options.id }) : '')
    return 0
  }
  takeRoadmapWarnings()
  const response = execute(args, io, io.now?.() ?? new Date())
  if (io.mark && ['start', 'next', 'submit', 'done'].includes(args.command ?? '') && response.result !== 'blocked') {
    const task = (response as { task?: unknown }).task
    const git = io.git ?? defaultGit(io.cwd)
    let branch = ''
    try { branch = git(['symbolic-ref', '--short', 'HEAD']) } catch {}
    const key = keyFromText(typeof task === 'string' ? task : args.task ?? '') ?? keyFromText(branch)
    if (key) io.mark(key)
  }
  const warnings = takeRoadmapWarnings()
  const output: FlowOutput = warnings.length ? { ...response, warnings } : response
  io.out(args.text ? renderText(output) : renderJson(output))

  return exitCode(response)
}
