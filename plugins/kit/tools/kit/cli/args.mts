export type Command = 'registry-validate' | 'adapters' | 'generate'
export type ParsedArgs =
  | { ok: true; command: Command; text: boolean; check: boolean; repoRoot?: string }
  | { ok: false; message: string }

const USAGE = 'usage: kit registry validate [--text] [--repo-root <path>] | kit adapters [--text] [--repo-root <path>] | kit generate [--check] [--text] [--repo-root <path>]'

export function parseArgs(argv: string[]): ParsedArgs {
  let command: Command
  let from: number
  if (argv[0] === 'registry' && argv[1] === 'validate') {
    command = 'registry-validate'
    from = 2
  } else if (argv[0] === 'adapters' || argv[0] === 'generate') {
    command = argv[0]
    from = 1
  } else {
    return { ok: false, message: USAGE }
  }

  let text = false
  let check = false
  let repoRoot: string | undefined
  for (let i = from; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--text') text = true
    else if (command === 'generate' && a === '--check') check = true
    else if (a === '--repo-root') {
      const v = argv[++i]
      if (!v || v.startsWith('-')) return { ok: false, message: `--repo-root требует путь; ${USAGE}` }
      repoRoot = v
    } else return { ok: false, message: `неизвестный флаг ${a}; ${USAGE}` }
  }
  return { ok: true, command, text, check, repoRoot }
}
