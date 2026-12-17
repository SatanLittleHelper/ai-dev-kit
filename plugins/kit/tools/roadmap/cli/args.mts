import type { Range } from '../src/types.mts'

const COMMANDS = ['validate', 'init', 'estimate', 'status', 'pick', 'close', 'mark', 'ticket', 'finish', 'launch'] as const
type Command = typeof COMMANDS[number]

const VALUE_FLAGS = {
  '--roadmap': 'roadmap', '--branch': 'branch', '--step-slug': 'stepSlug', '--ticket': 'ticket',
  '--days': 'days', '--gap': 'gap', '--status': 'status', '--spec': 'spec',
  '--plan': 'plan', '--test-plan': 'testPlan', '--manual': 'manual', '--agent': 'agent',
  '--basis': 'basis', '--clear': 'clear', '--blocked-by': 'blockedBy', '--key': 'key',
  '--backend': 'backend', '--dir': 'dir', '--forget': 'forget',
} as const

const BOOLEAN_FLAGS = { '--check': 'check', '--no-flow': 'noFlow', '--dry-run': 'dryRun', '--replace': 'replace', '--unblock': 'unblock', '--confirm-overlap': 'confirmOverlap', '--no-ticket': 'noTicket' } as const
const FLAGS: Record<Command, string[]> = {
  validate: [],
  init: [],
  estimate: ['--check'],
  status: [],
  pick: ['--roadmap', '--branch', '--step-slug', '--ticket'],
  close: ['--roadmap', '--days', '--gap', '--no-flow', '--dry-run'],
  mark: ['--roadmap', '--status', '--spec', '--plan', '--test-plan', '--manual', '--agent', '--basis', '--replace', '--clear', '--blocked-by', '--unblock'],
  ticket: ['--roadmap', '--key'],
  finish: ['--dry-run'],
  launch: ['--roadmap', '--ticket', '--no-ticket', '--backend', '--dir', '--forget', '--confirm-overlap', '--dry-run'],
}

type ValueKey = typeof VALUE_FLAGS[keyof typeof VALUE_FLAGS]
type BooleanKey = typeof BOOLEAN_FLAGS[keyof typeof BOOLEAN_FLAGS]
type Args = { command: Command; target?: string; text: boolean; check: boolean }
  & Partial<Record<ValueKey, string>> & Partial<Record<BooleanKey, boolean>>

type Parsed = { args: Args } | { error: string; text: boolean }

export function parseRange(value: string): Range | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)$/.exec(value.trim())
  return match ? { min: Number(match[1]), max: Number(match[2]) } : undefined
}

export function parseArgs(argv: string[]): Parsed {
  const [name, ...items] = argv
  const command = COMMANDS.find(value => value === name)
  const text = items.includes('--text')
  const error = (message: string): Parsed => ({ error: message, text })
  if (!command) return error(`Укажите команду: ${COMMANDS.join(', ')}, queue.`)

  const flags = ['--text', ...FLAGS[command]]
  const seen = new Set<string>()
  const args: Args = { command, text, check: false }
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (item.startsWith('-')) {
      if (!flags.includes(item)) return error(`Флаг ${item} недопустим для ${command}. Допустимые флаги: ${flags.join(', ')}.`)
      if (seen.has(item)) return error(`Флаг ${item} указан несколько раз.`)
      seen.add(item)

      if (Object.hasOwn(BOOLEAN_FLAGS, item)) {
        args[BOOLEAN_FLAGS[item as keyof typeof BOOLEAN_FLAGS]] = true
      } else if (Object.hasOwn(VALUE_FLAGS, item)) {
        const value = items[++index]
        if (!value?.trim() || (value.startsWith('-') && !(/^-\d/.test(value) && (item === '--days' || item === '--gap')))) {
          return error(`Укажите значение флага ${item}.`)
        }
        args[VALUE_FLAGS[item as keyof typeof VALUE_FLAGS]] = value
      }
    } else {
      if (args.target !== undefined) return error(`Лишний аргумент: ${item}.`)
      args.target = item
    }
  }

  if (command === 'launch' && args.forget !== undefined) {
    const conflict = ['--ticket', '--no-ticket', '--backend', '--dir', '--confirm-overlap', '--dry-run'].some(flag => seen.has(flag))
    if (conflict || args.target !== undefined) return error('--forget нельзя сочетать с идентификаторами шагов и флагами, кроме --roadmap.')
  }
  if (!args.target) {
    if (command === 'init' || command === 'finish') return error('Укажите слаг роадмапа.')
    if (command === 'pick' || command === 'close' || command === 'mark' || command === 'ticket') return error('Укажите идентификатор шага.')
    if (command === 'launch' && args.forget === undefined) return error('Укажите идентификаторы шагов через запятую.')
  }
  return { args }
}
