import { estimateRoadmaps } from '../src/estimate.mts'
import { processRunner, requireGit } from '../src/git.mts'
import { initRoadmap } from '../src/init.mts'
import { pickStep } from '../src/pick.mts'
import { statusOf } from '../src/status.mts'
import { blocked, errorMessage, ok } from '../src/types.mts'
import type { CommandResponse, Runner } from '../src/types.mts'
import { validateRoadmaps } from '../src/validate.mts'
import { parseArgs } from './args.mts'

type Response = CommandResponse
  | ReturnType<typeof estimateRoadmaps>
  | ReturnType<typeof initRoadmap>
  | ReturnType<typeof pickStep>
  | ReturnType<typeof statusOf>

function renderText(response: Response): string {
  if (response.result === 'blocked') {
    const problems = (response.problems ?? []).map(problem => {
      const location = [problem.slug, problem.line === undefined ? undefined : `строка ${problem.line}`].filter(Boolean).join(' ')
      return location ? `${location}: ${problem.message}` : problem.message
    })
    return [response.reason ? `Отказ: ${response.reason}` : 'Отказ.', ...problems].join('\n')
  }
  if (response.result === 'needs-input') {
    return [response.question, ...response.options.map((option, index) => `${index + 1}. ${option}`)].join('\n')
  }

  const lines: string[] = []
  if ('default' in response) {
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
    lines.push(`Ветка: ${response.branch}`, `База: ${response.base}`, response.flowCommand)
    if (response.note) lines.push(response.note)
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

interface CliIo { cwd: string; out(text: string): void; runner?: Runner; env?: NodeJS.ProcessEnv }

export function run(argv: string[], io: CliIo): number {
  const parsed = parseArgs(argv)
  const finish = (response: Response, text: boolean): number => {
    io.out(text ? renderText(response) : JSON.stringify(response))
    return response.result === 'ok' ? 0 : response.result === 'blocked' ? 1 : 2
  }
  if ('error' in parsed) return finish(blocked(parsed.error), parsed.text)

  const { args } = parsed
  const env = io.env ?? process.env
  const runner = io.runner ?? processRunner(env)
  let response: Response
  try {
    const root = requireGit(runner('git', ['rev-parse', '--show-toplevel'], { cwd: io.cwd }), 'Не удалось определить корень Git-репозитория')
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
        response = pickStep(root, args.target!, { roadmap: args.roadmap, branch: args.branch, stepSlug: args.stepSlug, run: runner, env })
        break
    }
  } catch (error) {
    response = blocked(errorMessage(error))
  }
  return finish(response, args.text)
}
