import { resolve } from 'node:path'
import { parseArgs } from './args.mts'
import { renderJson, renderText } from '../src/render.mts'
import { validate } from '../src/validate.mts'

export type DispatchResult = { code: 0 | 1 | 2; stdout: string; stderr: string }

export function dispatch(argv: string[], cwd: string): DispatchResult {
  const parsed = parseArgs(argv)
  if (!parsed.ok) return { code: 2, stdout: '', stderr: `${parsed.message}\n` }
  const report = validate(resolve(cwd, parsed.repoRoot ?? '.'))
  return { code: report.code, stdout: parsed.text ? renderText(report) : renderJson(report), stderr: '' }
}
