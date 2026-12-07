import { resolve } from 'node:path'
import { parseArgs } from './args.mts'
import { renderJson, renderText } from '../src/render.mts'
import { loadAdapterCatalog } from '../src/adapter-catalog.mts'
import { generate } from '../src/write-generated.mts'
import { validate } from '../src/validate.mts'
import { doctor } from '../src/doctor/doctor.mts'
import { systemRunner, update, type Runner } from '../src/update.mts'

export type DispatchResult = { code: 0 | 1 | 2; stdout: string; stderr: string }

export function dispatch(argv: string[], cwd: string, runner: Runner = systemRunner): DispatchResult {
  const parsed = parseArgs(argv)
  if (!parsed.ok) return { code: 2, stdout: '', stderr: `${parsed.message}\n` }
  if (parsed.command === 'update') {
    const { text, agents, fromSha } = parsed
    return update({ cwd, text, agents, fromSha }, runner)
  }
  if (parsed.command === 'doctor') return doctor({ cwd, text: parsed.text, agents: parsed.agents }, runner)
  const root = resolve(cwd, parsed.repoRoot ?? '.')
  if (parsed.command === 'adapters') {
    const catalog = loadAdapterCatalog(root)
    if (!catalog.ok) return { code: 2, stdout: '', stderr: `${catalog.message}\n` }
    const lines = catalog.adapters.map(({ id, name, status }) => [id, name, status].join('\t'))
    const stdout = parsed.text
      ? lines.map(line => line + '\n').join('')
      : JSON.stringify(catalog.adapters, null, 2) + '\n'
    return { code: 0, stdout, stderr: '' }
  }
  const report = parsed.command === 'generate' ? generate(root, parsed.check) : validate(root)
  return { code: report.code, stdout: parsed.text ? renderText(report) : renderJson(report), stderr: '' }
}
