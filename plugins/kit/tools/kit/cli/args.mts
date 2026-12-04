export type ParsedArgs = { ok: true; text: boolean; repoRoot?: string } | { ok: false; message: string }

const USAGE = 'usage: kit registry validate [--text] [--repo-root <path>]'

export function parseArgs(argv: string[]): ParsedArgs {
  if (argv[0] !== 'registry' || argv[1] !== 'validate') return { ok: false, message: USAGE }
  let text = false
  let repoRoot: string | undefined
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--text') text = true
    else if (a === '--repo-root') {
      const v = argv[++i]
      if (!v || v.startsWith('-')) return { ok: false, message: `--repo-root требует путь; ${USAGE}` }
      repoRoot = v
    } else return { ok: false, message: `неизвестный флаг ${a}; ${USAGE}` }
  }
  return { ok: true, text, repoRoot }
}
