import { parseArgs } from 'node:util'
import { computeScope } from '../src/scope.mts'

export interface Io { cwd: string; out(text: string): void }

const USAGE = 'Использование: changes scope [--base <ref>] [--text]'

export function run(argv: string[], io: Io): number {
  let json = true
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { base: { type: 'string' }, text: { type: 'boolean' } } })
    json = !values.text
    if (positionals.length !== 1 || positionals[0] !== 'scope') throw new Error(USAGE)
    const scope = computeScope(io.cwd, values.base)
    io.out(json
      ? JSON.stringify({ result: 'ok', ...scope })
      : [
          `База: ${scope.base}`,
          ...(scope.reason ? [scope.reason] : []),
          ...(scope.emptySummary ? [scope.emptySummary] : scope.files.map(file => `${file.status} ${file.path}`)),
          ...(scope.conventions.length ? [`Конвенции: ${scope.conventions.join(', ')}`] : []),
        ].join('\n'))
    return 0
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    io.out(json ? JSON.stringify({ result: 'blocked', reason }) : reason)
    return 2
  }
}
