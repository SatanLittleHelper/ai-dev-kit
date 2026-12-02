const COMMANDS = ['validate', 'init', 'estimate', 'status', 'pick'] as const
type Command = typeof COMMANDS[number]

interface Args {
  command: Command
  target?: string
  check: boolean
  text: boolean
  roadmap?: string
  branch?: string
  stepSlug?: string
}

type Parsed = { args: Args } | { error: string; text: boolean }

export function parseArgs(argv: string[]): Parsed {
  const [name, ...items] = argv
  const command = COMMANDS.find(value => value === name)
  const text = items.includes('--text')
  const error = (message: string): Parsed => ({ error: message, text })
  if (!command) return error(`Укажите команду: ${COMMANDS.join(', ')}.`)

  const flags = ['--text', ...(command === 'estimate' ? ['--check'] : []), ...(command === 'pick' ? ['--roadmap', '--branch', '--step-slug'] : [])]
  const seen = new Set<string>()
  const args: Args = { command, text, check: false }
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (item.startsWith('-')) {
      if (!flags.includes(item)) return error(`Флаг ${item} недопустим для ${command}. Допустимые флаги: ${flags.join(', ')}.`)
      if (seen.has(item)) return error(`Флаг ${item} указан несколько раз.`)
      seen.add(item)

      if (item === '--check') args.check = true
      if (item === '--roadmap' || item === '--branch' || item === '--step-slug') {
        const value = items[++index]
        if (!value || value.startsWith('-')) return error(`Укажите значение флага ${item}.`)
        if (item === '--roadmap') args.roadmap = value
        else if (item === '--branch') args.branch = value
        else args.stepSlug = value
      }
    } else {
      if (args.target !== undefined) return error(`Лишний аргумент: ${item}.`)
      args.target = item
    }
  }

  if (!args.target && (command === 'init' || command === 'pick')) {
    return error(command === 'init' ? 'Укажите слаг роадмапа.' : 'Укажите идентификатор шага.')
  }
  return { args }
}
