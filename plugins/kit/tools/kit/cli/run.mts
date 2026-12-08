import { resolve } from 'node:path'
import { parseArgs, generalHelp, commandHelp } from './args.mts'
import { renderJson, renderText } from '../src/render.mts'
import { loadAdapterCatalog } from '../src/adapter-catalog.mts'
import { generate } from '../src/write-generated.mts'
import { validate } from '../src/validate.mts'
import { doctor } from '../src/doctor/doctor.mts'
import { systemRunner, update, type Runner } from '../src/update.mts'
import { install } from '../src/install/install.mts'
import { setup } from '../src/setup.mts'
import { status } from '../src/status.mts'

export type DispatchResult = { code: 0 | 1 | 2; stdout: string; stderr: string }

export function dispatch(argv: string[], cwd: string, runner: Runner = systemRunner): DispatchResult {
  if (argv.length === 0) return { code: 2, stdout: generalHelp(), stderr: '' }
  if (argv[0] === '--help' || argv[0] === '-h') return { code: 0, stdout: generalHelp(), stderr: '' }
  const parsed = parseArgs(argv)
  if (!parsed.ok) return { code: 2, stdout: '', stderr: `${parsed.message}\n` }
  if (parsed.flags.help) return { code: 0, stdout: commandHelp(parsed.command), stderr: '' }
  const text = Boolean(parsed.flags['--text'])
  const agents = parsed.flags['--agents'] as string | undefined
  if (parsed.command === 'update') return update({ cwd, text, agents, fromSha: parsed.flags['--from-sha'] as string | undefined, preview: Boolean(parsed.flags['--preview']), rollback: Boolean(parsed.flags['--rollback']) }, runner)
  if (parsed.command === 'doctor') return doctor({ cwd, text, agents }, runner)
  if (parsed.command === 'setup') return setup({ cwd, text }, runner)
  if (parsed.command === 'install') return install({ cwd, dryRun: Boolean(parsed.flags['--dry-run']), noButtons: Boolean(parsed.flags['--no-buttons']), bootstrap: Boolean(parsed.flags['--bootstrap']), agents, text, components: parsed.positionals }, runner)
  if (parsed.command === 'status') return status({ cwd, agents, text }, runner)
  const root = resolve(cwd, (parsed.flags['--repo-root'] as string | undefined) ?? '.')
  if (parsed.command === 'adapters') {
    const catalog = loadAdapterCatalog(root)
    if (!catalog.ok) return { code: 2, stdout: '', stderr: `${catalog.message}\n` }
    const lines = catalog.adapters.map(({ id, name, status }) => [id, name, status].join('\t'))
    const stdout = text
      ? lines.map(line => line + '\n').join('')
      : JSON.stringify(catalog.adapters, null, 2) + '\n'
    return { code: 0, stdout, stderr: '' }
  }
  const report = parsed.command === 'generate' ? generate(root, Boolean(parsed.flags['--check'])) : validate(root)
  return { code: report.code, stdout: text ? renderText(report) : renderJson(report), stderr: '' }
}
