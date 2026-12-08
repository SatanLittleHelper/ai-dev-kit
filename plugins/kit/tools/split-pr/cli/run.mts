import { parseArgs } from 'node:util'
import { approve, commit, init, plan, recordPr, reviewed, status } from '../src/commands.mts'
import type { Response } from '../src/commands.mts'
import { Fail, processRunner } from '../src/core.mts'
import type { Context, Runner } from '../src/core.mts'

const USAGE = 'Команды: init --base <ветка> [--unstage], plan <blocks.json>, approve, commit [--amend] [--add <путь>], reviewed, record-pr <url>, status.'

// Флаги и число позиционных аргументов каждой команды.
const COMMANDS: Record<string, { flags: string[]; args: number }> = {
  init: { flags: ['base', 'unstage'], args: 0 },
  plan: { flags: [], args: 1 },
  approve: { flags: [], args: 0 },
  commit: { flags: ['amend', 'add'], args: 0 },
  reviewed: { flags: [], args: 0 },
  'record-pr': { flags: [], args: 1 },
  status: { flags: [], args: 0 },
}

interface Io { cwd: string; out(text: string): void; env?: NodeJS.ProcessEnv; runner?: Runner }

export function run(argv: string[], io: Io): number {
  const text = argv.includes('--text')
  const print = (response: Response | { result: 'blocked'; message: string }): number => {
    const options = 'options' in response ? (response.options as string[]).map((option, i) => `${i + 1}. ${option}`) : []
    io.out(text ? [response.message, ...('question' in response ? [response.question] : []), ...options].join('\n') : JSON.stringify(response))
    return response.result === 'ok' ? 0 : response.result === 'partial' ? 1 : 2
  }

  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        text: { type: 'boolean' },
        base: { type: 'string' },
        unstage: { type: 'boolean' },
        amend: { type: 'boolean' },
        add: { type: 'string', multiple: true },
      },
    })
    const [name, ...rest] = positionals
    const spec = Object.hasOwn(COMMANDS, name ?? '') ? COMMANDS[name] : undefined
    const unknown = Object.keys(values).filter(flag => flag !== 'text' && !spec?.flags.includes(flag))
    if (!spec || rest.length !== spec.args || unknown.length) throw new Fail(USAGE)
    if (name === 'init' && !values.base?.trim()) throw new Fail('Укажите --base <ветка>.')

    const env = io.env ?? process.env
    const runner = io.runner ?? processRunner({ ...process.env, ...env })
    const top = runner('git', ['rev-parse', '--show-toplevel'], { cwd: io.cwd })
    if (top.code !== 0) throw new Fail('Это не Git-репозиторий.')
    const ctx: Context = { root: top.stdout.trim(), run: runner, env }

    switch (name) {
      case 'init': return print(init(ctx, values.base!, values.unstage ?? false))
      case 'plan': return print(plan(ctx, rest[0], io.cwd))
      case 'approve': return print(approve(ctx))
      case 'commit': return print(commit(ctx, values.amend ?? false, values.add ?? []))
      case 'reviewed': return print(reviewed(ctx))
      case 'record-pr': return print(recordPr(ctx, rest[0]))
      default: return print(status(ctx))
    }
  } catch (error) {
    return print({ result: 'blocked', message: error instanceof Error ? error.message : String(error) })
  }
}
