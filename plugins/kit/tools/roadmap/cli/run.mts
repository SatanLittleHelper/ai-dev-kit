import { closeStep } from '../src/close.mts'
import { estimateRoadmaps } from '../src/estimate.mts'
import { finishRoadmap } from '../src/finish.mts'
import { processRunner, requireGit } from '../src/git.mts'
import { initRoadmap } from '../src/init.mts'
import { markStep } from '../src/mark.mts'
import { pickStep } from '../src/pick.mts'
import { statusOf } from '../src/status.mts'
import { setStepTicket } from '../src/ticket.mts'
import { blocked, errorMessage, ok } from '../src/types.mts'
import type { CommandResponse, Estimate, Range, Runner } from '../src/types.mts'
import { validateRoadmaps } from '../src/validate.mts'
import { parseArgs, parseRange } from './args.mts'
import { runQueue } from './queue.mts'

type Response = CommandResponse
  | ReturnType<typeof estimateRoadmaps>
  | ReturnType<typeof initRoadmap>
  | ReturnType<typeof pickStep>
  | ReturnType<typeof statusOf>
  | ReturnType<typeof closeStep>
  | ReturnType<typeof markStep>
  | ReturnType<typeof finishRoadmap>
  | ReturnType<typeof runQueue>

const formatRange = ({ min, max }: Range): string => `${min}–${max}д`
const formatEstimate = (estimate: Estimate | null | undefined): string => estimate
  ? `вручную ${formatRange(estimate.manual)}, с агентом ${formatRange(estimate.agent)}`
  : '—'

function renderSummary(rows: { id: string; estimate?: Estimate | null; actualDays: number | null }[]): string {
  return [
    'Шаг | Оценка | Факт',
    ...rows.map(({ id, estimate, actualDays }) => `${id} | ${formatEstimate(estimate)} | ${actualDays === null ? '—' : `${actualDays}д`}`),
  ].join('\n')
}

function renderText(response: Response): string {
  if (response.result === 'blocked') {
    const problems = (response.problems ?? []).filter(problem => !response.reason?.split('\n').includes(problem.message)).map(problem => {
      const location = [problem.slug, problem.line === undefined ? undefined : `строка ${problem.line}`].filter(Boolean).join(' ')
      return location ? `${location}: ${problem.message}` : problem.message
    })
    return [response.reason ? `Отказ: ${response.reason}` : 'Отказ.', ...problems].join('\n')
  }
  if (response.result === 'needs-input') {
    return [response.question, ...response.options.map((option, index) => `${index + 1}. ${option}`)].join('\n')
  }

  const lines: string[] = []
  if ('queue' in response) {
    const { queue } = response
    lines.push(`Очередь ${queue.source}`, ...queue.tasks.map(task => [task.id, task.status, task.title, task.reason].filter(Boolean).join(' · ')))
    lines.push(...queue.questions.filter(question => question.answer === undefined)
      .map(question => `Вопрос ${question.number} (${question.task}): ${question.question} Допущение: ${question.assumption}`))
    if ('stale' in response && response.stale.length) lines.push(`Нет среди открытых шагов роадмапа: ${response.stale.join(', ')}`)
  } else if ('counts' in response) {
    lines.push(`Очередь ${response.source}: ${Object.entries(response.counts).map(([status, count]) => `${status} ${count}`).join(', ')}`)
    if ('batch' in response) lines.push(`На согласование: ${response.batch.map(task => task.id).join(', ') || 'нечего'}`)
  } else if ('actions' in response) {
    lines.push(...response.actions, `Оценка/факт: ${formatEstimate(response.estimate)} / ${response.actualDays}д`)
    if ('removed' in response && response.removed) lines.push(`Роадмап удалён целиком (последний шаг): ${response.removed.length} файл(ов). Закоммитьте удаление вместе с PR.`)
  } else if ('summary' in response) {
    lines.push(`Коммит: ${response.commit}`)
    if (response.note) lines.push(response.note, renderSummary(response.summary))
    lines.push(response.removed.length
      ? `${response.note ? 'К удалению' : 'Удалено'}:\n${response.removed.join('\n')}`
      : 'Файлов к удалению нет.')
  } else if ('id' in response) {
    lines.push(`Шаг ${response.id}: записано.`)
  } else if ('default' in response) {
    lines.push(`Основная ветка: ${response.default}, отставание: ${response.behind}`)
    lines.push(`PR-синхронизация: ${response.prSync.state === 'ok' ? 'ok' : `пропущена: ${response.prSync.reason}`}`)
    for (const { slug, steps } of response.roadmaps) {
      for (const step of steps) {
        const waiting = [...(step.waitingFor ?? []), ...(step.waitingPrs ?? []).map(number => `PR #${number}`)]
        lines.push([
          `${slug} ${step.id} ${step.status}`,
          waiting.length && `ждёт: ${waiting.join(', ')}`,
          step.pr && `PR #${step.pr.number}`,
          step.base && `база: ${step.base.branch} (PR #${step.base.pr})`,
        ].filter(Boolean).join(', '))
      }
    }
  } else if ('flowCommand' in response) {
    lines.push(`Ветка: ${response.branch}`, `База: ${response.base}`)
    if (response.note) lines.push(response.note)
    lines.push(response.flowCommand)
  } else if ('roadmaps' in response) {
    for (const roadmap of response.roadmaps) {
      lines.push(`${roadmap.slug}: ${roadmap.changed ? 'оценка обновлена' : 'оценка актуальна'}`)
    }
    if (!lines.length) lines.push('Роадмапов с состоянием нет.')
  } else if ('slug' in response) {
    lines.push(`${response.slug}: состояние создано.`)
  } else {
    lines.push('Проверка пройдена.')
  }

  if ('warnings' in response) lines.push(...(response.warnings ?? []).map(warning => `Предупреждение: ${warning}`))
  return lines.join('\n')
}

interface CliIo { cwd: string; out(text: string): void; err?(text: string): void; runner?: Runner; env?: NodeJS.ProcessEnv }

const repositoryRoot = (runner: Runner, cwd: string): string =>
  requireGit(runner('git', ['rev-parse', '--show-toplevel'], { cwd }), 'Не удалось определить корень Git-репозитория')

export function run(argv: string[], io: CliIo): number {
  const finish = (response: Response, text: boolean): number => {
    io.out(text ? renderText(response) : JSON.stringify(response))
    return response.result === 'ok' ? 0 : response.result === 'blocked' ? 1 : 2
  }
  const env = io.env ?? process.env
  const runner = io.runner ?? processRunner(env)
  const queue = argv[0] === 'queue'
  const parsed = queue ? undefined : parseArgs(argv)
  if (parsed && 'error' in parsed) return finish(blocked(parsed.error), parsed.text)

  const args = parsed?.args
  const text = args ? args.text : argv.includes('--text')
  let response: Response
  try {
    const root = repositoryRoot(runner, io.cwd)
    if (!args) return finish(runQueue(root, argv.slice(1)), text)
    switch (args.command) {
      case 'validate': {
        const problems = validateRoadmaps(root, args.target)
        response = problems.length ? blocked(undefined, problems) : ok({})
        break
      }
      case 'init':
        response = initRoadmap(root, args.target!)
        break
      case 'estimate':
        response = estimateRoadmaps(root, { slug: args.target, check: args.check })
        break
      case 'status':
        response = statusOf(root, { slug: args.target, run: runner, env })
        break
      case 'pick':
        response = pickStep(root, args.target!, { roadmap: args.roadmap, branch: args.branch, stepSlug: args.stepSlug, ticket: args.ticket, run: runner, env })
        break
      case 'close':
        response = closeStep(root, args.target ?? '', {
          roadmap: args.roadmap,
          days: args.days === undefined ? undefined : Number(args.days),
          gap: args.gap === undefined ? undefined : Number(args.gap),
          noFlow: args.noFlow,
          dryRun: args.dryRun,
          run: runner,
        })
        break
      case 'mark': {
        const manual = args.manual === undefined ? undefined : parseRange(args.manual)
        const agent = args.agent === undefined ? undefined : parseRange(args.agent)
        response = (args.manual !== undefined && !manual) || (args.agent !== undefined && !agent)
          ? blocked('Укажите диапазоны --manual и --agent в виде 2-3.')
          : markStep(root, args.target ?? '', { ...args, manual, agent })
        break
      }
      case 'ticket':
        response = setStepTicket(root, args.target ?? '', { roadmap: args.roadmap, key: args.key ?? '' })
        break
      case 'finish':
        response = finishRoadmap(root, args.target ?? '', {
          dryRun: args.dryRun,
          run: runner,
          onSummary: rows => io.err?.(renderSummary(rows)),
        })
        break
    }
  } catch (error) {
    response = blocked(errorMessage(error))
  }
  return finish(response, text)
}
