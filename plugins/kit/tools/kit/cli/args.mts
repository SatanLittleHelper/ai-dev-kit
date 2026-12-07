export type Command = 'registry-validate' | 'adapters' | 'generate' | 'update' | 'doctor'
export type ParsedArgs =
  | { ok: true; command: Command; text: boolean; check: boolean; repoRoot?: string; agents?: string; fromSha?: string }
  | { ok: false; message: string }

const USAGE = 'usage: kit registry validate [--text] [--repo-root <path>] | kit adapters [--text] [--repo-root <path>] | kit generate [--check] [--text] [--repo-root <path>] | kit update [--agents <claude,codex,opencode>] [--text] | kit doctor [--agents <claude,codex,opencode>] [--text] (коды: 0 ошибок нет, 1 есть ошибки, 2 диагностика невозможна)'

export function parseArgs(argv: string[]): ParsedArgs {
  let command: Command
  let from: number
  if (argv[0] === 'registry' && argv[1] === 'validate') {
    command = 'registry-validate'
    from = 2
  } else if (argv[0] === 'adapters' || argv[0] === 'generate' || argv[0] === 'update' || argv[0] === 'doctor') {
    command = argv[0]
    from = 1
  } else {
    return { ok: false, message: USAGE }
  }

  let text = false
  let check = false
  let repoRoot: string | undefined
  let agents: string | undefined
  let fromSha: string | undefined
  for (let i = from; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--text') text = true
    else if (command === 'generate' && a === '--check') check = true
    else if (((command === 'update' || command === 'doctor') && a === '--agents') || (command === 'update' && a === '--from-sha')) {
      const v = argv[++i]
      if (v === undefined || v.startsWith('-')) return { ok: false, message: `${a} требует значение; ${USAGE}` }
      if (a === '--agents') agents = v
      else fromSha = v
    } else if (command !== 'update' && command !== 'doctor' && a === '--repo-root') {
      const v = argv[++i]
      if (!v || v.startsWith('-')) return { ok: false, message: `--repo-root требует путь; ${USAGE}` }
      repoRoot = v
    } else return { ok: false, message: `неизвестный флаг ${a}; ${USAGE}` }
  }
  return { ok: true, command, text, check, repoRoot, agents, fromSha }
}
