import { loadConfig } from '../src/config.mts'
import { CliError, EXIT, cut, mask } from '../src/errors.mts'
import { fetchPage, type Deps } from '../src/fetch.mts'
import { secretsOf } from '../src/net.mts'
import { lineCount, withOutline } from '../src/outline.mts'
import { READ_DEFAULT, READ_MAX, read } from '../src/read.mts'
import { searchPages } from '../src/search.mts'
import { clean, listPages, readCurrent } from '../src/store.mts'

const VALUE_FLAGS = new Set(['section', 'section-index', 'lines', 'from', 'to', 'max-bytes'])

export type RunDeps = Deps & { out: (text: string) => void }

function parseArgs(argv: string[]): { positional: string[]; flags: Record<string, string>; text: boolean } {
  const positional: string[] = []
  const flags: Record<string, string> = {}
  let text = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--text') {
      text = true
    } else if (arg.startsWith('--')) {
      const name = arg.slice(2)
      if (!VALUE_FLAGS.has(name)) throw new CliError(`Неизвестный флаг ${arg}`, 'usage', EXIT.USAGE)
      const value = argv[(index += 1)]
      if (value === undefined) throw new CliError(`${arg} требует значения`, 'usage', EXIT.USAGE)
      flags[name] = value
    } else {
      positional.push(arg)
    }
  }
  return { positional, flags, text }
}

const num = (value: string | undefined, flag: string): number | undefined => {
  if (value === undefined) return undefined
  if (!/^\d+$/.test(value)) throw new CliError(`${flag}: нужно целое число`, 'usage', EXIT.USAGE)
  return Number(value)
}

const human = (body: Record<string, unknown>): string =>
  Object.entries(body).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('\n')

async function execute(deps: RunDeps, flags: Record<string, string>, positional: string[]): Promise<Record<string, unknown>> {
  const [command, arg] = positional
  const need = (what: string): string => {
    if (!arg) throw new CliError(`Не хватает аргумента: ${what}`, 'usage', EXIT.USAGE)
    return arg
  }
  switch (command) {
    case 'fetch': return fetchPage(need('адрес страницы'), deps)
    case 'search': return searchPages(need('ключевые слова запроса'), deps)
    case 'read': {
      const id = need('идентификатор страницы')
      const { markdown, meta, revision } = readCurrent(deps.cwd, id)
      const configured = loadConfig(deps.cwd).maxBytes
      const fallback = configured !== undefined && configured >= 16 && configured <= READ_MAX ? configured : READ_DEFAULT
      return read(markdown, {
        section: flags.section,
        sectionIndex: num(flags['section-index'], '--section-index'),
        lines: flags.lines,
        from: flags.from,
        to: num(flags.to, '--to'),
        maxBytes: num(flags['max-bytes'], '--max-bytes') ?? fallback,
      }, { id, title: String(meta.title ?? id), version: meta.version, revision })
    }
    case 'outline': {
      const id = need('идентификатор страницы')
      const { markdown, meta } = readCurrent(deps.cwd, id)
      return withOutline({ result: 'ok', id, title: cut(String(meta.title ?? id)), lines: lineCount(markdown) }, markdown)
    }
    case 'list': return listPages(deps.cwd)
    case 'clean': return { result: 'ok', removed: clean(deps.cwd, arg) }
    default: throw new CliError(`Неизвестная команда «${cut(String(command ?? ''))}»: search, fetch, read, outline, list, clean`, 'usage', EXIT.USAGE)
  }
}

// Любой текст ошибки перед выводом очищается от токена и производных значений авторизации.
function secretsFrom(env: Record<string, string | undefined>): string[] {
  const token = env.CONFLUENCE_PERSONAL_TOKEN?.trim()
  const email = env.CONFLUENCE_EMAIL?.trim()
  return token ? secretsOf({ token, email: email || undefined }) : []
}

export async function run(argv: string[], deps: RunDeps): Promise<number> {
  let text = false
  try {
    const parsed = parseArgs(argv)
    text = parsed.text
    const body = await execute(deps, parsed.flags, parsed.positional)
    deps.out(text ? human(body) : JSON.stringify(body))
    return body.result === 'needs-input' ? EXIT.USAGE : EXIT.OK
  } catch (error) {
    const known = error instanceof CliError
    const body = { result: 'error', kind: known ? error.kind : 'internal', message: mask(known ? error.message : String(error), ...secretsFrom(deps.env)) }
    deps.out(text ? human(body) : JSON.stringify(body))
    return known ? error.exit : EXIT.FAILURE
  }
}
