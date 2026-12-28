import { issueKeysOf } from '../src/status.mts'
import { resolveConfig, TOKEN_ENV } from '../src/config.mts'
import type { Config } from '../src/config.mts'
import { answerableItems, contextOnlyItems, groupRows, intakeItems, loadPr, pullRows, routeOf, stackDescendantsOf } from '../src/status.mts'
import { PlanError, renderPlan, validateAssessments } from '../src/plan.mts'
import type { Assessment } from '../src/plan.mts'
import { nextOf, renderOverview } from '../src/next.mts'
import { collectCiLog } from '../src/ci-log.mts'
import { buildContext, localState } from './context.mts'
import { renderDashboard } from '../src/dashboard.mts'
import { OutdatedBranchError, PublishUnknownError } from '../src/types.mts'
import type { ForgeProvider, PullDraft, MergeMethod } from '../src/types.mts'
import { CliError, parseDraft, parsePullDraft, parseReplies } from './draft.mts'
import { digestOf, renderPreview } from './preview.mts'
import type { Payload } from './preview.mts'
import { isFeatureOn } from '../src/features.mts'
import { isWorklogOn, readRequiredApprovals } from '../src/devconv.mts'
import { buildTimeline } from '../src/timeline.mts'
import { sessionCommand } from './session.mts'
import { keyFromText } from '../../shared/activity.mts'

const USAGE_CODE = 2
const UNKNOWN_STATUS_CODE = 3
const FAILURE_CODE = 1
// Команды разбора своего PR: их вызовы — отметки времени для worklog.
const MARKED: readonly string[] = ['route', 'context', 'plan', 'next', 'feedback', 'threads', 'ci', 'ci-log', 'reply']
const MERGE_METHODS: readonly MergeMethod[] = ['merge', 'squash', 'rebase']
const isMergeMethod = (value: unknown): value is MergeMethod => MERGE_METHODS.includes(value as MergeMethod)
const VALUE_FLAGS: readonly string[] = ['key', 'file', 'host', 'owner', 'repo', 'state', 'head', 'method', 'format', 'digest', 'out', 'url', 'show', 'carry', 'title', 'message-file', 'head-sha']
const BOOLEAN_FLAGS: readonly string[] = ['confirm', 'no-approval', 'full', 'checkout']
const USAGE = `Использование:
  whoami
  pr timeline --key <ключ задачи>
  pr list [--state open|closed]
  pr find --head <ветка>
  pr create --file draft.json [--confirm]
  pr files <N>
  pr get <N> | pr ci <N> | pr reviews <N> | pr threads <N> | pr feedback <N>
  pr ci-log <N>
  pr dashboard [--format markdown|json]
  pr route <N>
  pr context <N>
  pr plan <N> --file assessments.json [--out plan.md]
  pr next <N>
  pr overview <N>
  pr merge <N> [--method merge|squash|rebase] [--no-approval] [--confirm]
  pr review <N> --file draft.json [--head-sha <headSha из prepare>] [--confirm --digest <отпечаток из dry-run>]
  pr reply <N> --file replies.json [--confirm --digest <отпечаток из dry-run>]
  pr session prepare <N> [--show <категории через запятую>] [--full] [--checkout]
  pr session start <N> --title <заголовок>
  pr session answer --url <адрес сессии> --file <ответы.json>
  pr session collect (--url <адрес сессии> | --message-file <вывод фоновой команды ревью>) [--out <файл>] [--carry <файл>]
  pr session brief <N> --file <черновик-ревью.json> --out <бриф.md>
Репозиторий — из git remote origin или флагов --host --owner --repo. Токен — переменная FORGEJO_TOKEN или GITEA_TOKEN.`

export interface Io {
  mark?(key: string): void
  now?(): Date
  env(name: string): string | undefined
  remoteUrl(): string
  readFile(path: string): string
  writeFile?(path: string, text: string): void
  git?(args: string[]): { code: number; stdout: string }
  listDir?(path: string): string[]
  out(text: string): void
  err(text: string): void
  createProvider(config: Config): ForgeProvider
  beforeCreate?(draft: PullDraft): void | Promise<void>
  sessionHttp?(method: string, url: string, body?: string): Promise<{ status: number; text: string }>
}

export interface Args {
  positional: string[]
  flags: Record<string, string | true>
}

function usageError(message: string): CliError {
  return new CliError(`${message}\n${USAGE}`, USAGE_CODE)
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = []
  const flags: Record<string, string | true> = {}
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    const name = arg.slice(2)
    if (BOOLEAN_FLAGS.includes(name)) flags[name] = true
    else if (VALUE_FLAGS.includes(name)) {
      const value = argv[++index]
      if (value === undefined) throw usageError(`у флага --${name} нет значения`)
      flags[name] = value
    } else throw usageError(`неизвестный флаг --${name}`)
  }
  return { positional, flags }
}

function numberArg(value: string | undefined): number {
  if (!value || !/^\d+$/.test(value)) throw usageError('нужен номер PR')
  return Number(value)
}

function fileArg(args: Args, io: Io): string {
  const path = args.flags.file
  if (typeof path !== 'string') throw usageError('нужен --file')
  try {
    return io.readFile(path)
  } catch {
    throw new CliError(`не удалось прочитать файл ${path}`, USAGE_CODE)
  }
}

function print(io: Io, value: unknown): void {
  io.out(JSON.stringify(value, null, 2))
}

function repoFlags(args: Args): { host?: string; owner?: string; repo?: string } {
  const text = (name: string) => (typeof args.flags[name] === 'string' ? args.flags[name] as string : undefined)
  return { host: text('host'), owner: text('owner'), repo: text('repo') }
}

async function execute(argv: string[], io: Io): Promise<void> {
  const args = parseArgs(argv)
  const [group, command, target] = args.positional
  const confirm = args.flags.confirm === true

  if (group === 'pr' && command === 'session') {
    // TODO(remove-flag): features.forgejoPrReview — убрать флаг после отладки
    if (!isFeatureOn(io.readFile)) throw new CliError('фича выключена: features.forgejoPrReview', USAGE_CODE)
    return sessionCommand(target, args, io, () => io.createProvider(resolveConfig({ flags: repoFlags(args), env: name => io.env(name), remoteUrl: io.remoteUrl() })))
  }

  const isWhoami = group === 'whoami'
  const known = ['list', 'find', 'create', 'get', 'files', 'ci', 'ci-log', 'reviews', 'threads', 'feedback', 'dashboard', 'route', 'merge', 'review', 'reply', 'context', 'plan', 'next', 'overview', 'timeline']
  if (!isWhoami && !(group === 'pr' && known.includes(command))) throw usageError('неизвестная команда')
  const number = ['list', 'find', 'create', 'dashboard', 'timeline'].includes(command) || isWhoami ? 0 : numberArg(target)
  if (command === 'timeline' && typeof args.flags.key !== 'string') throw usageError('нужен --key <ключ задачи>')
  const head = args.flags.head
  if (command === 'find' && (typeof head !== 'string' || !head.trim() || head.startsWith('--'))) {
    throw usageError('нужен --head <ветка>')
  }
  const method = args.flags.method ?? 'merge'
  if (command === 'merge' && !isMergeMethod(method)) throw usageError('--method: merge, squash или rebase')
  const pullDraft = command === 'create' ? parsePullDraft(fileArg(args, io)) : undefined
  if (pullDraft && !confirm) return print(io, { dryRun: true, action: 'create', payload: pullDraft })
  const draft = command === 'review' ? parseDraft(fileArg(args, io)) : undefined
  const replies = command === 'reply' ? parseReplies(fileArg(args, io)) : undefined
  const headSha = typeof args.flags['head-sha'] === 'string' ? args.flags['head-sha'] : undefined
  const payload: Payload | undefined = draft ? { action: 'review', draft, ...(headSha === undefined ? {} : { headSha }) } : replies ? { action: 'reply', replies } : undefined
  if (payload) {
    if (!confirm) return io.out(renderPreview(number, payload))
    if (args.flags.digest !== digestOf(number, payload)) {
      throw new CliError('публикация без показа текста: сначала запустите команду без --confirm, покажите текст пользователю и передайте --digest из её вывода (файл изменился — отпечаток тоже)', USAGE_CODE)
    }
  }

  const config = resolveConfig({ flags: repoFlags(args), env: name => io.env(name), remoteUrl: io.remoteUrl() })
  const provider = io.createProvider(config)
  const draftKey = pullDraft && keyFromText(`${pullDraft.head} ${pullDraft.title}`)
  if (draftKey) io.mark?.(draftKey)
  if (io.mark && MARKED.includes(command) && isWorklogOn(io.readFile)) {
    const [key] = await provider.getPull(number).then(issueKeysOf).catch((): string[] => [])
    if (key) io.mark(key)
  }
  if (command === 'timeline') return print(io, await buildTimeline(provider, args.flags.key as string))

  if (draft && headSha !== undefined && (await provider.getPull(number)).headSha !== headSha) {
    throw new CliError('head PR изменился с момента подготовки ревью: комментарии привязаны к старым строкам. Повторите pr session prepare и ревью на текущей ревизии', USAGE_CODE)
  }

  if (isWhoami) return print(io, { login: await provider.currentUser() })
  if (command === 'find' && typeof head === 'string') return print(io, await provider.findOpenPull(head))
  if (pullDraft) {
    await io.beforeCreate?.(pullDraft)
    return print(io, await provider.createPull(pullDraft))
  }
  if (command === 'list') return print(io, await provider.listPulls(args.flags.state === 'closed' ? 'closed' : 'open'))
  if (command === 'get') return print(io, { ...(await provider.getPull(number)), pullRef: provider.pullRef(number) })
  if (command === 'files') return print(io, await provider.listPullFiles(number))
  if (command === 'ci') return print(io, await provider.getCiStatus((await provider.getPull(number)).headSha))
  if (command === 'ci-log') {
    const write = io.writeFile
    if (!write) throw new CliError('запись файла недоступна', USAGE_CODE)
    const top = io.git?.(['rev-parse', '--show-toplevel'])
    const dir = `${top?.code === 0 ? top.stdout.trim() : '.'}/tmp/ci/${number}`
    return print(io, await collectCiLog(provider, number, config.repo, (name, text) => {
      write(`${dir}/${name}`, text)
      return `${dir}/${name}`
    }))
  }
  if (command === 'reviews') return print(io, await provider.listReviews(number))
  if (command === 'threads') return print(io, await provider.listThreads(number))
  if (command === 'feedback') return print(io, intakeItems(await loadPr(provider, number)))
  if (command === 'dashboard') {
    const { rows, truncated } = await pullRows(provider, Date.now(), readRequiredApprovals(io.readFile))
    const result = { ...groupRows(rows), truncated }
    const format = args.flags.format ?? 'markdown'
    if (format !== 'markdown' && format !== 'json') throw usageError('--format: markdown или json')
    return format === 'json' ? print(io, result) : io.out(renderDashboard(result, readRequiredApprovals(io.readFile)))
  }
  // TODO(remove-flag): features.forgejoPrReview — убрать флаг после отладки
  if (command === 'route') return print(io, await routeOf(provider, number, { reviewSession: isFeatureOn(io.readFile), requiredApprovals: readRequiredApprovals(io.readFile) }))
  if (command === 'context') return print(io, await buildContext(provider, number, io))
  if (command === 'plan') return print(io, await planCommand(provider, number, args, io))
  if (command === 'next') {
    const [route, discussion, pull] = await Promise.all([routeOf(provider, number, { requiredApprovals: readRequiredApprovals(io.readFile) }), provider.listThreads(number), provider.getPull(number)])
    return print(io, nextOf(route, pull.title, discussion.threads, localState(io, pull.headRef)))
  }
  if (command === 'overview') {
    const [data, files, route] = await Promise.all([loadPr(provider, number), provider.listPullFiles(number), routeOf(provider, number, { requiredApprovals: readRequiredApprovals(io.readFile) })])
    return io.out(renderOverview(data, files, data.reviews, { threads: data.threads, general: data.general }, route.isOwn && route.status === 'ждём ревью'))
  }
  if (command === 'merge') {
    const noApproval = args.flags['no-approval'] === true
    if (noApproval && !(await provider.isRepoAdmin())) {
      throw new CliError('флаг --no-approval доступен только владельцу репозитория', FAILURE_CODE)
    }
    const route = await routeOf(provider, number, { requiredApprovals: readRequiredApprovals(io.readFile) })
    if (noApproval ? !route.mergeableWithoutApproval : route.action !== 'merge') {
      const reason = route.stackParent !== null && (noApproval || route.action === 'merge-blocked') ? `сначала влейте #${route.stackParent}` : `статус «${route.status}»`
      throw new CliError(`PR ${number} нельзя влить сейчас: ${reason}`, FAILURE_CODE)
    }
    if (!confirm) return print(io, { dryRun: true, action: 'merge', pull: number, base: route.baseRef, method, ci: route.ci, ...(noApproval ? { noApproval: true } : {}) })
    // Дети считаем до слияния: после него Forgejo перенацеливает их на основную ветку и связь теряется.
    const stackOpen = stackDescendantsOf((await provider.getPull(number)), await provider.listPulls('open'))
    const forced = await merge(provider, number, method as MergeMethod, route.headSha, noApproval)
    return print(io, { merged: true, pull: number, method, ...(forced ? { forced } : {}), stackOpen })
  }
  if (draft) return print(io, { published: true, ...(await provider.publishReview(number, draft)) })
  await provider.publishReplies(number, replies ?? [])
  return print(io, { published: true, count: replies?.length ?? 0 })
}

function parseAssessments(text: string): Assessment[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new CliError('файл оценок: не JSON', USAGE_CODE)
  }
  if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'object' || item === null || typeof (item as Assessment).id !== 'string' || typeof (item as Assessment).class !== 'string')) {
    throw new CliError('файл оценок: нужен массив объектов { id, class, ... }', USAGE_CODE)
  }
  return parsed as Assessment[]
}

async function planCommand(provider: ForgeProvider, number: number, args: Args, io: Io): Promise<unknown> {
  const assessments = parseAssessments(fileArg(args, io))
  const context = await buildContext(provider, number, io)
  let plan: string
  try {
    plan = renderPlan(context, validateAssessments(context, assessments))
  } catch (error) {
    if (error instanceof PlanError) throw new CliError(`оценки не подходят к замечаниям PR ${number}:\n${error.message}`, USAGE_CODE)
    throw error
  }
  const out = args.flags.out
  if (typeof out !== 'string') return { plan }
  if (!io.writeFile) throw new CliError('запись файла недоступна', USAGE_CODE)
  io.writeFile(out, plan)
  return { written: out, items: answerableItems(context.items).length, contextOnly: contextOnlyItems(context.items).length, ci: context.ci.failed.length, conflict: context.conflict !== null, branch: context.branch }
}

// Отставание от базовой ветки — единственный отказ сервера, который обходим сами: остальные условия к этому моменту уже пройдены.
async function merge(provider: ForgeProvider, number: number, method: MergeMethod, headSha: string, force: boolean): Promise<'outdated' | undefined> {
  try {
    await provider.mergePull(number, method, headSha, force)
    return undefined
  } catch (error) {
    if (!(error instanceof OutdatedBranchError)) throw error
    const blocked = !(await provider.isRepoAdmin()) ? 'влить принудительно может только администратор репозитория'
      : await provider.hasProtectedFiles() ? 'в репозитории настроены защищённые файлы, принудительное слияние обошло бы и эту проверку'
        : null
    if (blocked) throw new CliError(`PR ${number} отстаёт от базовой ветки: ${blocked}`, FAILURE_CODE)
    await provider.mergePull(number, method, headSha, true)
    return 'outdated'
  }
}

function exitCodeOf(error: unknown): number {
  if (error instanceof CliError) return error.code
  return error instanceof PublishUnknownError ? UNKNOWN_STATUS_CODE : FAILURE_CODE
}

export async function run(argv: string[], io: Io): Promise<number> {
  try {
    await execute(argv, io)
    return 0
  } catch (error) {
    const secrets = TOKEN_ENV.map(name => io.env(name)?.trim()).filter((value): value is string => Boolean(value))
    io.err(secrets.reduce((text, secret) => text.split(secret).join('***'), (error as Error).message))
    return exitCodeOf(error)
  }
}
