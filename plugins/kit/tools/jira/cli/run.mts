import { basename, dirname, join } from 'node:path'
import type { Page } from 'playwright-core'
import { assertNoLintErrors, formatErrors, lintIssueDraft, lintMarkup, lintTitle } from '../src/draft/lint.mts'
import { parseDraft } from '../src/draft/split.mts'
import { commentIssue } from '../src/scenarios/comment-issue.mts'
import { editIssue } from '../src/scenarios/edit-issue.mts'
import { planAfterMerge, withTesterEmail } from '../src/after-merge.mts'
import { loadConfig, loadMergedConfig, resolveDryRun, resolveIssueType, resolveProject } from '../src/config.mts'
import type { JiraConfig } from '../src/config.mts'
import { CliError, EXIT, technicalCode } from '../src/errors.mts'
import { launch, openJira, whenClosed, withSession } from '../src/browser.mts'
import { ensurePlaywright, jiraHome, loadPlaywright, npmInstall, profilePath, withLock } from '../src/profile.mts'
import type { PlaywrightModule } from '../src/profile.mts'
import { createIssue } from '../src/scenarios/create-issue.mts'
import { transitionIssue } from '../src/scenarios/transition-issue.mts'
import { getIssue } from '../src/scenarios/get-issue.mts'
import type { Activity } from '../../shared/activity.mts'
import { planWorklog } from '../src/worklog/entries.mts'
import type { Timeline } from '../src/worklog/entries.mts'
import { loadWorklogConfig } from '../src/worklog/config.mts'
import { addWorklog, readWorklogComments } from '../src/worklog/rest.mts'
import { parseDraftArgs, parseCommentArgs, parseEditArgs, parseAfterMergeArgs, parseCreateArgs, parseTransitionArgs, parseGetArgs, parseBatchArgs, parseWorklogArgs, usageError } from './args.mts'

import { runBatch } from './batch.mts'

const DEFAULT_TIMEOUT_MS = 30_000

export interface Io {
  cwd: string
  mark?(key: string): void
  activity?(key: string): Activity
  env: NodeJS.ProcessEnv
  readFile(path: string): string
  writeFile(path: string, content: string): void
  out(text: string): void
  err(text: string): void
}

const playwrightDir = (io: Io): string => io.env.JIRA_PLAYWRIGHT_DIR ?? jiraHome(io.env)
const timeoutMs = (io: Io): number => Number(io.env.JIRA_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS

async function withProfile<T>(io: Io, config: JiraConfig, action: (pw: PlaywrightModule, home: string) => Promise<T>): Promise<T> {
  const home = jiraHome(io.env)
  return withLock(home, config.host, () => action(loadPlaywright(playwrightDir(io)), home))
}

function noArguments(rest: string[]): void {
  if (rest.length > 0) throw usageError(`Лишние аргументы: ${rest.join(' ')}`)
}

async function status(rest: string[], io: Io): Promise<number> {
  noArguments(rest)
  const config = loadConfig(io.cwd, io.readFile)
  return withProfile(io, config, (pw, home) => withSession(pw, profilePath(home, config.host), true, async page => {
    page.setDefaultTimeout(timeoutMs(io))
    await openJira(page, config.baseUrl)
    io.err('Сессия Jira активна.')
    return 0
  }))
}

async function login(rest: string[], io: Io): Promise<number> {
  noArguments(rest)
  const config = loadConfig(io.cwd, io.readFile)
  ensurePlaywright(playwrightDir(io), npmInstall)
  return withProfile(io, config, async (pw, home) => {
    const context = await launch(pw, profilePath(home, config.host), false)
    const page = context.pages()[0] ?? await context.newPage()
    await page.goto(config.baseUrl)
    io.err('Войдите в Jira в открытом окне, затем закройте его.')
    await whenClosed(context)
    return 0
  })
}

async function create(rest: string[], io: Io): Promise<number> {
  const config = loadConfig(io.cwd, io.readFile)
  const args = parseCreateArgs(rest, io.readFile)
  assertNoLintErrors([...lintTitle(args.title), ...lintMarkup(args.body)], 'Задача')
  const dryRun = resolveDryRun(args.dryRun, config)
  if (dryRun && args.dryRun === undefined) io.err('Пробный запуск включён настройкой jira.dryRun; для настоящего создания добавьте --no-dry-run.')
  const request = { ...args, dryRun, project: resolveProject(args.project, config), type: resolveIssueType(args.type, config) }
  return withProfile(io, config, async (pw, home) => {
    // Пробный запуск всегда с видимым окном и ждёт его закрытия; JIRA_HEADLESS=1 отключает это для автотестов.
    const headed = Boolean(request.dryRun) && io.env.JIRA_HEADLESS !== '1'
    return withSession(pw, profilePath(home, config.host), !headed, async page => {
      // Подписка на закрытие окна — до заполнения формы, иначе ранее закрытое окно оставит CLI висеть.
      let pause: (() => Promise<void>) | undefined
      if (headed) {
        const closed = whenClosed(page.context())
        pause = () => closed
      }
      const result = await createIssue(page, { baseUrl: config.baseUrl, timeoutMs: timeoutMs(io), progress: io.err, pause }, request)
      io.out(JSON.stringify(result))
    if ('key' in result && typeof result.key === 'string') io.mark?.(result.key)
      return 0
    })
  })
}

function assertExpectedInstance(config: JiraConfig, io: Io): void {
  const expected = io.env.JIRA_EXPECTED_INSTANCE
  if (expected && config.baseUrl !== expected) {
    throw new CliError(`Настройка jira.baseUrl не указывает на ожидаемый экземпляр Jira: ${expected}.`, EXIT.FAILURE)
  }
}

async function transition(rest: string[], io: Io): Promise<number> {
  const args = parseTransitionArgs(rest)
  const config = loadConfig(io.cwd, io.readFile)
  assertExpectedInstance(config, io)
  const dryRun = resolveDryRun(args.dryRun, config)
  const headed = io.env.JIRA_HEADLESS === '0' || (dryRun && io.env.JIRA_HEADLESS !== '1')
  if (dryRun && args.dryRun === undefined) {
    io.err('Пробный запуск включён настройкой jira.dryRun. Для реального перехода добавьте --no-dry-run.')
  }
  return withProfile(io, config, (pw, home) => withSession(pw, profilePath(home, config.host), !headed, async page => {
    const closed = headed && dryRun ? whenClosed(page.context()) : undefined
    const result = await transitionIssue(page, {
      key: args.key,
      target: args.target,
      statusName: args.statusName,
      assignee: args.assignee,
      assignReporter: args.assignReporter,
      assignSelf: args.assignSelf,
      config,
      dryRun,
      timeoutMs: timeoutMs(io),
      pause: closed ? () => closed : undefined,
    })
    io.out(JSON.stringify(result))
    io.mark?.(args.key)
    return 0
  }))
}

async function isBugCard(key: string, io: Io): Promise<boolean> {
  const config = loadConfig(io.cwd, io.readFile)
  return withProfile(io, config, (pw, home) => withSession(pw, profilePath(home, config.host), true, async page => {
    const card = await getIssue(page, { key, config, timeoutMs: timeoutMs(io) })
    return card.isBug === true
  }))
}

async function afterMerge(rest: string[], io: Io): Promise<number> {
  const args = parseAfterMergeArgs(rest)
  const path = join(io.cwd, '.claude', 'dev-conventions.json')
  // Значения для плана читаются из смерженных dev-conventions (local побеждает), как у всех потребителей конфига.
  const json = (loadMergedConfig(io.cwd, io.readFile) ?? {}) as Parameters<typeof planAfterMerge>[0]
  const plan = planAfterMerge(json, args)
  if (plan.result === 'skipped') {
    io.out(JSON.stringify(plan))
    return 0
  }
  // Баг проверяет тот, кто его завёл: тип берётся с карточки, потому что мердж идёт и без состояния flow.
  const bug = !args.noAssignee && await isBugCard(plan.key, io)
  if (plan.result === 'needs-tester-email' && !bug) {
    io.out(JSON.stringify(plan))
    return 0
  }
  if (args.testerEmail && !bug) {
    // Адрес сохраняется в проектный файл (не в local). Сырое текстовое чтение — чтобы withTesterEmail сохранил остальное как есть.
    let raw = '{}'
    try { raw = io.readFile(path) } catch { /* нет проектного файла — write-back создаст его */ }
    try { io.writeFile(path, withTesterEmail(raw, args.testerEmail)) }
    catch (error) { throw new CliError(`Не удалось сохранить адрес тестировщика в настройках${technicalCode(error) ? ` (${technicalCode(error)})` : ''}.`, EXIT.FAILURE, 'config.write') }
  }

  const argv = [plan.key, '--to', 'testing']
  const assignee = bug ? args.testerEmail : plan.result === 'ready' ? plan.assignee : undefined
  if (assignee) argv.push('--assignee', assignee)
  else if (bug) argv.push('--assignee-reporter')
  if (args.dryRun !== undefined) argv.push(args.dryRun ? '--dry-run' : '--no-dry-run')
  let reply = ''
  let code: number
  try { code = await transition(argv, { ...io, out: text => { reply = text } }) }
  catch (error) {
    if (error instanceof CliError) throw new CliError(`${error.message}${args.testerEmail && !bug ? ' Адрес тестировщика уже сохранён в настройках.' : ''}`, error.code, `transition.${error.stage ?? 'operation'}`)
    throw error
  }
  if (code === 0) io.out(JSON.stringify({ result: 'done', ...JSON.parse(reply) }))
  return code
}

async function get(rest: string[], io: Io): Promise<number> {
  const args = parseGetArgs(rest)
  const config = loadConfig(io.cwd, io.readFile)
  return withProfile(io, config, (pw, home) => withSession(pw, profilePath(home, config.host), true, async page => {
    const result = await getIssue(page, { key: args.key, config, timeoutMs: timeoutMs(io), withDescription: args.withDescription, withSubtasks: args.withSubtasks, withComments: args.withComments, attachmentsCwd: args.withAttachments ? io.cwd : undefined })
    io.out(JSON.stringify(result))
    io.mark?.(args.key)
    return 0
  }))
}

function readText(io: Io, path: string): string {
  try {
    return io.readFile(path)
  } catch (error) {
    throw new CliError(`не удалось прочитать файл ${path}${technicalCode(error) ? ` (${technicalCode(error)})` : ''}`, EXIT.FAILURE, 'read')
  }
}

function writeText(io: Io, path: string, content: string): void {
  try {
    io.writeFile(path, content)
  } catch (error) {
    throw new CliError(`Не удалось записать файл ${path}${technicalCode(error) ? ` (${technicalCode(error)})` : ''}.`, EXIT.FAILURE, 'write')
  }
}

// Работает только с файлами: ни Jira, ни настройки проекта не нужны.
function draft(rest: string[], io: Io): number {
  const args = parseDraftArgs(rest)
  const text = readText(io, args.file)
  if (args.action === 'split') {
    const parsed = parseDraft(text)
    if (!parsed.ok) throw new CliError(`Черновик не разобран:\n${formatErrors(parsed.errors)}`, EXIT.FAILURE, 'parse')
    const stem = join(args.outDir ?? dirname(args.file), basename(args.file).replace(/\.[^.]+$/, ''))
    writeText(io, `${stem}.title.txt`, parsed.title)
    writeText(io, `${stem}.body.txt`, parsed.body)
    io.out(JSON.stringify({ title: `${stem}.title.txt`, body: `${stem}.body.txt` }))
    return 0
  }
  const errors = args.kind === 'issue' ? lintIssueDraft(text) : lintMarkup(text)
  io.out(JSON.stringify({ ok: errors.length === 0, errors }))
  return errors.length === 0 ? 0 : EXIT.FAILURE
}

async function writeToIssue<T>(
  io: Io,
  config: JiraConfig,
  dryRun: boolean,
  action: (page: Page, pause?: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const headed = io.env.JIRA_HEADLESS === '0' || (dryRun && io.env.JIRA_HEADLESS !== '1')
  return withProfile(io, config, (pw, home) => withSession(pw, profilePath(home, config.host), !headed, async page => {
    const closed = headed && dryRun ? whenClosed(page.context()) : undefined
    return action(page, closed ? () => closed : undefined)
  }))
}

async function comment(rest: string[], io: Io): Promise<number> {
  const args = parseCommentArgs(rest, io.readFile)
  assertNoLintErrors(lintMarkup(args.body), 'Комментарий')
  const config = loadConfig(io.cwd, io.readFile)
  assertExpectedInstance(config, io)
  const dryRun = resolveDryRun(args.dryRun, config)
  if (dryRun && args.dryRun === undefined) io.err('Пробный запуск включён настройкой jira.dryRun; для настоящей записи добавьте --no-dry-run.')
  const result = await writeToIssue(io, config, dryRun, (page, pause) => commentIssue(page, {
    key: args.key, body: args.body, config, dryRun, timeoutMs: timeoutMs(io), pause,
  }))
  io.out(JSON.stringify(result))
    io.mark?.(args.key)
  return 0
}

async function edit(rest: string[], io: Io): Promise<number> {
  const args = parseEditArgs(rest, io.readFile)
  assertNoLintErrors([...(args.title ? lintTitle(args.title) : []), ...(args.body ? lintMarkup(args.body) : [])], 'Правка')
  const config = loadConfig(io.cwd, io.readFile)
  const dryRun = resolveDryRun(args.dryRun, config)
  if (dryRun && args.dryRun === undefined) io.err('Пробный запуск включён настройкой jira.dryRun; для настоящей записи добавьте --no-dry-run.')
  const result = await writeToIssue(io, config, dryRun, (page, pause) => editIssue(page, {
    key: args.key, title: args.title, body: args.body, config, dryRun, timeoutMs: timeoutMs(io), pause,
  }))
  io.out(JSON.stringify(result))
    io.mark?.(args.key)
  return 0
}

function readTimeline(io: Io, path: string, key: string): Timeline {
  let value: Timeline
  try { value = JSON.parse(readText(io, path)) as Timeline }
  catch (error) { throw error instanceof CliError ? error : new CliError(`${path} — невалидный JSON.`, EXIT.FAILURE, 'parse') }
  if (value?.key !== key || !Array.isArray(value.pulls) || !Array.isArray(value.open)) {
    throw new CliError(`${path} не похож на timeline задачи ${key}.`, EXIT.FAILURE, 'parse')
  }
  return value
}

async function worklog(rest: string[], io: Io): Promise<number> {
  const args = parseWorklogArgs(rest)
  const settings = loadWorklogConfig(loadMergedConfig(io.cwd, io.readFile))
  const print = (value: unknown): number => { io.out(JSON.stringify(value)); return 0 }
  if (!settings.enabled) return print({ result: 'skipped', reason: 'disabled' })
  if (!args.timeline) return print({ result: 'needs-timeline' })
  const timeline = readTimeline(io, args.timeline, args.key)
  if (timeline.open.length) return print({ result: 'skipped', reason: 'stack-open', open: timeline.open })
  if (!timeline.pulls.length) return print({ result: 'skipped', reason: 'no-pulls' })
  const config = loadConfig(io.cwd, io.readFile)
  const dryRun = resolveDryRun(args.dryRun, config)
  return withProfile(io, config, (pw, home) => withSession(pw, profilePath(home, config.host), true, async page => {
    page.setDefaultTimeout(timeoutMs(io))
    await openJira(page, config.baseUrl)
    const request = { baseUrl: config.baseUrl, key: args.key, timeoutMs: timeoutMs(io) }
    const existing = await readWorklogComments(page, request)
    const activity = io.activity?.(args.key) ?? { spans: [], unread: false, broken: false }
    const plan = planWorklog({ timeline, activity, existing, calendar: settings.calendar, overrides: args.overrides })
    if (!args.confirm) return print({ result: 'preview', key: args.key, ...plan })
    if (dryRun) return print({ result: 'done', status: 'dry-run', key: args.key, ...plan })
    for (const entry of plan.entries) await addWorklog(page, request, entry)
    return print({ result: 'done', status: 'written', key: args.key, ...plan })
  }))
}

export async function run(argv: string[], io: Io): Promise<number> {
  try {
    const [command, ...rest] = argv
    if (command === 'batch') return await runBatch(parseBatchArgs(rest), io, (config, action) =>
      withProfile(io, config, (pw, home) => withSession(pw, profilePath(home, config.host), true, action)))
    if (command === 'create') return await create(rest, io)
    if (command === 'transition') return await transition(rest, io)
    if (command === 'worklog') return await worklog(rest, io)
    if (command === 'after-merge') return await afterMerge(rest, io)
    if (command === 'get') return await get(rest, io)
    if (command === 'draft') return draft(rest, io)
    if (command === 'comment') return await comment(rest, io)
    if (command === 'edit') return await edit(rest, io)
    if (command === 'status') return await status(rest, io)
    if (command === 'login') return await login(rest, io)
    throw usageError('Неизвестная команда.')
  } catch (error) {
    const command = argv[0] ?? 'cli'
    const name = command === 'draft' && ['split', 'lint'].includes(argv[1]) ? `draft ${argv[1]}` : command
    const stage = error instanceof CliError ? error.stage ?? 'arguments' : 'operation'
    const message = error instanceof CliError ? error.message : 'Неизвестная техническая ошибка.'
    io.err(`[jira ${name}/${stage}] ${message}`)
    return error instanceof CliError ? error.code : EXIT.FAILURE
  }
}
