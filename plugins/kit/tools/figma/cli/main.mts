import { existsSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { baseline, check } from '../src/baseline.mts'
import { spent } from '../src/cache.mts'
import { context, type Deps } from '../src/context.mts'
import { CliError } from '../src/errors.mts'
import { find, read } from '../src/find.mts'
import { clean, refresh, status } from '../src/fresh.mts'
import { pull } from '../src/pull.mts'
import { fills, render } from '../src/render.mts'

const USAGE = 'figma pull <ссылка> [--page <имя>] | find <текст> | read <узел…> [--depth <n>] [--max-bytes <n>] | render <узел…> --format png|svg | fills <узел…> | status | refresh <ссылка> | baseline <узел> --out <путь.png> | check <каталог> | clean [<файл>]; --file <ключ>'

export async function run(argv: string[], deps: Deps): Promise<{ answer: object; exit: number }> {
  let dir: string | undefined
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
      page: { type: 'string' }, depth: { type: 'string' }, 'max-bytes': { type: 'string' },
      format: { type: 'string' }, out: { type: 'string' }, file: { type: 'string' },
    } })
    const [command, ...rest] = positionals
    const [first] = rest
    const ctx = context(deps)
    dir = ctx.dir
    const number = (value: string | undefined) => value === undefined ? undefined : Number(value)
    const ok = (answer: object) => ({ answer, exit: 0 })
    if (command === 'pull' && first) return ok(await pull(ctx, first, { page: values.page }))
    if (command === 'find' && first) return ok(find(ctx, rest.join(' '), values.file))
    if (command === 'read') return ok(read(ctx, rest, { file: values.file, depth: number(values.depth), maxBytes: number(values['max-bytes']) }))
    if (command === 'render' && (values.format === 'png' || values.format === 'svg')) return ok(await render(ctx, rest, values.format, values.file))
    if (command === 'fills') return ok(await fills(ctx, rest, values.file))
    if (command === 'status') return ok(await status(ctx))
    if (command === 'refresh' && first) return ok(await refresh(ctx, first))
    if (command === 'baseline' && first && values.out) return ok(await baseline(ctx, first, values.out, values.file))
    if (command === 'clean') return ok(await clean(ctx, first))
    if (command === 'check' && first) {
      const report = check(ctx, first)
      return { answer: report, exit: report.result === 'ok' ? 0 : 1 }
    }
    throw new CliError(USAGE, 'usage', 2)
  } catch (error) {
    const known = error instanceof CliError
    let message = (error as Error).message.split('\n')[0]
    if (deps.env.FIGMA_TOKEN) message = message.replaceAll(deps.env.FIGMA_TOKEN, '<token>')
    const answer = known && error.kind === 'needs-input'
      ? { result: 'needs-input', question: message }
      : { result: 'error', kind: known ? error.kind : 'failure', message, ...(known && error.extra) }
    // расход запросов виден и после отказа; даты кэша у неудачного ответа нет
    if (dir) Object.assign(answer, { cachedAt: null, requestsThisMonth: spent(dir, deps.now()) })
    return { answer, exit: known ? error.exit : 1 }
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const { answer, exit } = await run(process.argv.slice(2), { cwd: process.cwd(), env: process.env, fetch, now: () => new Date() })
  process.stdout.write(`${JSON.stringify(answer)}\n`)
  process.exitCode = exit
}
