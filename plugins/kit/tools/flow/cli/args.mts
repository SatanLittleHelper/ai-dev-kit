export interface ParsedArgs {
  positional: string[]
  noTracker: boolean
  text: boolean
  stopActive?: boolean
  branch?: string
  confirmJira?: boolean
  noSubagents?: boolean
  noDryRun?: boolean
  commentState?: 'posted' | 'missing'
  type?: string
  command?: string
  task?: string
  reason?: string
  stepDir?: string
  draft?: string
  method?: string
  agent?: string
  evidence?: string
  timeout?: string
  sessionLog?: string
  since?: string
  until?: string
  stage?: string
  id?: string
  kind?: string
  runCommand?: string
  skip?: string
  unavailable?: string
  what?: string
  commands?: string
  gap?: string
  check?: boolean
  byStage?: boolean
  error?: string
}

const VALUE_FLAGS = { '--type': 'type', '--branch': 'branch', '--method': 'method', '--agent': 'agent', '--evidence': 'evidence', '--task': 'task', '--reason': 'reason', '--step-dir': 'stepDir', '--draft': 'draft', '--timeout': 'timeout', '--gap': 'gap', '--session-log': 'sessionLog', '--since': 'since', '--until': 'until', '--stage': 'stage', '--id': 'id', '--kind': 'kind', '--command': 'runCommand', '--skip': 'skip', '--unavailable': 'unavailable', '--what': 'what', '--commands': 'commands' } as const

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = { positional: [], noTracker: false, text: false }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--no-tracker') parsed.noTracker = true
    else if (arg === '--text') parsed.text = true
    else if (arg === '--stop-active') parsed.stopActive = true
    else if (arg === '--confirm-jira') parsed.confirmJira = true
    else if (arg === '--check') parsed.check = true
    else if (arg === '--by-stage') parsed.byStage = true
    else if (arg === '--comment-posted') parsed.commentState = 'posted'
    else if (arg === '--comment-missing') parsed.commentState = 'missing'
    else if (arg === '--no-dry-run') parsed.noDryRun = true
    else if (arg === '--no-subagents') parsed.noSubagents = true
    else if (Object.hasOwn(VALUE_FLAGS, arg)) {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) return { ...parsed, error: `Флаг ${arg} требует значение.` }

      parsed[VALUE_FLAGS[arg as keyof typeof VALUE_FLAGS]] = value
      index += 1
    } else if (arg.startsWith('--')) return { ...parsed, error: `Неизвестный флаг ${arg}.` }
    else if (parsed.command === undefined) parsed.command = arg
    else parsed.positional.push(arg)
  }

  return parsed
}
