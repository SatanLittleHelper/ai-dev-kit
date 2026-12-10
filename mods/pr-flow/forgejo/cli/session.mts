import { prepare } from '../src/review/prepare.mts'
import { CATEGORY_ORDER } from '../src/review/classify.mts'
import type { Category } from '../src/review/classify.mts'
import { collectFrom, loopbackBase, postAnnotation, readDraft, watchOnce } from '../src/review/session.mts'
import type { Annotation, Out, Source } from '../src/review/session.mts'
import type { ForgeProvider } from '../src/types.mts'
import { CliError } from './draft.mts'
import type { Args, Io } from './run.mts'

const USAGE_CODE = 2

type Handler = (args: Args, io: Io, provider: ForgeProvider) => Promise<void>

const print = (io: Io, value: unknown): void => io.out(JSON.stringify(value, null, 2))

function numberOf(args: Args): number {
  const value = args.positional[3]
  if (!value || !/^\d+$/.test(value)) throw new CliError('нужен номер PR', USAGE_CODE)
  return Number(value)
}

function categoriesOf(args: Args): Category[] {
  const raw = args.flags.show
  if (typeof raw !== 'string') return []
  const names = raw.split(',').map(name => name.trim()).filter(Boolean)
  const unknown = names.filter(name => !CATEGORY_ORDER.includes(name as Category))
  if (unknown.length > 0) throw new CliError(`--show: неизвестные категории ${unknown.join(', ')}; допустимы ${CATEGORY_ORDER.join(', ')}`, USAGE_CODE)
  return names as Category[]
}

const prepareHandler: Handler = async (args, io, provider) => {
  const result = await prepare(provider, numberOf(args), io, { show: categoriesOf(args), full: args.flags.full === true })
  print(io, result)
}

const SOURCES: readonly string[] = ['claude', 'claude-context', 'reviewer']

function flag(args: Args, name: string): string {
  const value = args.flags[name]
  if (typeof value !== 'string') throw new CliError(`pr session: нужен --${name}`, USAGE_CODE)
  return value
}

function readText(io: Io, path: string): string {
  try {
    return io.readFile(path)
  } catch {
    throw new CliError(`не удалось прочитать файл ${path}`, USAGE_CODE)
  }
}

function baseOf(args: Args): string {
  try {
    return loopbackBase(flag(args, 'url'))
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError((error as Error).message, USAGE_CODE)
  }
}

function parseAnswers(text: string): Out[] {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new CliError('файл ответов: не JSON', USAGE_CODE)
  }
  const list = Array.isArray(raw) ? raw : [raw]
  if (list.length === 0) throw new CliError('файл ответов: пусто', USAGE_CODE)
  return list.map((item, index) => {
    const entry = item as Record<string, unknown>
    const at = `файл ответов: [${index}]`
    if (typeof entry !== 'object' || entry === null) throw new CliError(`${at} должен быть объектом`, USAGE_CODE)
    if (typeof entry.filePath !== 'string' || entry.filePath === '') throw new CliError(`${at}.filePath должен быть непустой строкой`, USAGE_CODE)
    const { lineStart, lineEnd } = entry
    if (typeof lineStart !== 'number' || typeof lineEnd !== 'number' || !Number.isInteger(lineStart) || !Number.isInteger(lineEnd) || lineStart < 1 || lineEnd < lineStart) {
      throw new CliError(`${at}: lineStart и lineEnd должны быть целыми, lineEnd не меньше lineStart`, USAGE_CODE)
    }
    if (typeof entry.text !== 'string' || entry.text === '') throw new CliError(`${at}.text должен быть непустой строкой`, USAGE_CODE)
    const side = entry.side === undefined ? 'new' : entry.side
    if (side !== 'new' && side !== 'old') throw new CliError(`${at}.side: new или old`, USAGE_CODE)
    const source = entry.source === undefined ? 'claude' : entry.source
    if (typeof source !== 'string' || !SOURCES.includes(source)) throw new CliError(`${at}.source: ${SOURCES.join(' | ')}`, USAGE_CODE)
    return { source: source as Source, filePath: entry.filePath, lineStart, lineEnd, side, text: entry.text }
  })
}

const watchHandler: Handler = async (args, io) => {
  const base = baseOf(args)
  const patch = readText(io, flag(args, 'patch'))
  const seenPath = flag(args, 'seen')
  let known: string[] = []
  try {
    known = JSON.parse(io.readFile(seenPath)) as string[]
  } catch {
    known = []
  }
  const wait = typeof args.flags.wait === 'string' ? Number(args.flags.wait) : 0
  if (!Number.isFinite(wait) || wait < 0) throw new CliError('--wait: неотрицательное число секунд', USAGE_CODE)
  // Слепок нужен `collect`: после вердикта Plannotator закрывает сервер и живого черновика уже нет.
  const snapshot = args.flags.snapshot
  const { items, ids } = await watchOnce(io, base, patch, new Set(known), wait, typeof snapshot === 'string'
    ? draft => io.writeFile?.(snapshot, JSON.stringify(draft))
    : undefined)
  io.writeFile?.(seenPath, JSON.stringify(ids))
  print(io, items)
}

const answerHandler: Handler = async (args, io) => {
  const base = baseOf(args)
  const answers = parseAnswers(readText(io, flag(args, 'file')))
  for (const answer of answers) await postAnnotation(io, base, answer)
  print(io, { posted: answers.length })
}

function readSnapshot(io: Io, path: string): Annotation[] | undefined {
  try {
    const parsed = JSON.parse(io.readFile(path)) as { codeAnnotations?: unknown }
    return Array.isArray(parsed.codeAnnotations) ? (parsed.codeAnnotations as Annotation[]) : undefined
  } catch {
    return undefined
  }
}

const collectHandler: Handler = async (args, io) => {
  const base = baseOf(args)
  let annotations: Annotation[]
  try {
    annotations = (await readDraft(io, base)).codeAnnotations
  } catch (error) {
    // После вердикта Plannotator закрывает сервер: тогда берём последний слепок `watch --snapshot`.
    const snapshot = typeof args.flags.snapshot === 'string' && (error as Error).message.startsWith('сессия Plannotator недоступна') ? readSnapshot(io, args.flags.snapshot) : undefined
    if (snapshot === undefined) throw error
    annotations = snapshot
  }
  const collected = collectFrom(annotations)
  const out = args.flags.out
  const carry = args.flags.carry
  if (typeof out === 'string') io.writeFile?.(out, JSON.stringify(collected, null, 2))
  if (typeof carry === 'string') io.writeFile?.(carry, JSON.stringify(collected.carried, null, 2))
  print(io, collected)
}

export const SUBCOMMANDS: Record<string, Handler> = { prepare: prepareHandler, watch: watchHandler, answer: answerHandler, collect: collectHandler }

export async function sessionCommand(sub: string | undefined, args: Args, io: Io, makeProvider: () => ForgeProvider): Promise<void> {
  if (sub === undefined || !Object.hasOwn(SUBCOMMANDS, sub)) {
    throw new CliError('pr session: нужна подкоманда prepare, watch, answer или collect', USAGE_CODE)
  }
  const provider = makeProvider()
  if (!(await provider.isRepoAdmin())) {
    throw new CliError('режим ревью в Plannotator доступен только администратору репозитория', USAGE_CODE)
  }
  await SUBCOMMANDS[sub](args, io, provider)
}
