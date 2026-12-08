import { parseArgs } from 'node:util'
import { create, type Report } from '../src/create.mts'
import { OPTIONAL_BLOCKS, type Block } from '../src/dependencies.mts'
import { detect } from '../src/detect.mts'
import { systemRunner, type Runner } from '../src/runner.mts'

export type DispatchResult = { code: 0 | 1 | 2; stdout: string; stderr: string }

const HELP = `nest-scaffold detect [--text]
nest-scaffold create <name> [--workspace nx|nest] [--versioning yes|no] [--dir <путь>]
                     [--guards <путь импорта>|local] [--logger <путь импорта>|local]
                     [--response <путь импорта>|local|skip] [--with http,auth] [--dry-run] [--text]`

const CODES = { ok: 0, failed: 1, blocked: 2, 'needs-input': 2 } as const

const usage = (message: string): DispatchResult => ({ code: 2, stdout: '', stderr: `${message}\n\n${HELP}\n` })

function renderText(report: Report): string {
  if (report.result === 'needs-input') {
    return report.questions.map(q => `${q.flag}: ${q.question}${q.options.length ? ` [${q.options.join(' | ')}]` : ''}`).join('\n')
  }
  if (report.result === 'blocked') return report.error
  return [
    `${report.result}: ${report.appDir} (${report.environment})`,
    `выполнено: ${report.done.join(', ') || '—'}`,
    `осталось: ${report.pending.join(', ') || '—'}`,
    `dependencies: ${report.dependencies.dependencies.join(' ')}`,
    `devDependencies: ${report.dependencies.devDependencies.join(' ')}`,
    ...(report.kept ? [`не перезаписаны: ${report.kept.join(', ')}`] : []),
    ...(report.manual ?? []).map(entry => `вручную ${entry.file}: ${entry.reason}\n${entry.snippet}`),
    ...(report.error ? [report.error] : []),
  ].join('\n')
}

const OPTIONS = {
  workspace: { type: 'string' }, versioning: { type: 'string' }, dir: { type: 'string' },
  guards: { type: 'string' }, logger: { type: 'string' }, response: { type: 'string' }, with: { type: 'string' }, 'dry-run': { type: 'boolean' },
  text: { type: 'boolean' }, help: { type: 'boolean' },
} as const

export function dispatch(argv: string[], cwd: string, runner: Runner = systemRunner): DispatchResult {
  let parsed
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true })
  } catch (error) {
    return usage((error as Error).message)
  }
  const { values, positionals: [command, name, ...rest] } = parsed
  if (values.help || command === 'help') return { code: 0, stdout: `${HELP}\n`, stderr: '' }

  if (command === 'detect' && !name) {
    const environment = detect(cwd)
    const stdout = values.text
      ? `${environment.kind}: ${environment.evidence.join(', ') || '—'}\n`
      : JSON.stringify({ result: 'ok', ...environment }, null, 2) + '\n'
    return { code: 0, stdout, stderr: '' }
  }

  if (command !== 'create' || !name || rest.length) return usage('Неизвестная команда')
  if (!/^[a-z][a-z0-9-]*$/.test(name)) return usage('Имя приложения: строчные латинские буквы, цифры и дефис')
  const { workspace, versioning } = values
  if (workspace && workspace !== 'nx' && workspace !== 'nest') return usage('--workspace: nx или nest')
  if (versioning && versioning !== 'yes' && versioning !== 'no') return usage('--versioning: yes или no')
  const blocks = values.with?.split(',') ?? []
  if (blocks.some(block => !OPTIONAL_BLOCKS.includes(block as Block))) return usage(`--with: ${OPTIONAL_BLOCKS.join(', ')}`)

  const report = create(cwd, {
    name,
    workspace: workspace as 'nx' | 'nest' | undefined,
    versioning: versioning as 'yes' | 'no' | undefined,
    dir: values.dir,
    guards: values.guards,
    logger: values.logger,
    response: values.response,
    blocks: blocks as Block[],
    dryRun: values['dry-run'] ?? false,
  }, runner)

  const stdout = values.text ? `${renderText(report)}\n` : JSON.stringify(report, null, 2) + '\n'
  return { code: CODES[report.result], stdout, stderr: '' }
}
