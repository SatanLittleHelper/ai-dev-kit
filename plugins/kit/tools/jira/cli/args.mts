import { CliError, EXIT, technicalCode } from '../src/errors.mts'
import { isIssueKey } from '../src/issue-key.mts'
import type { Part } from '../src/worklog/entries.mts'

export const USAGE = `Использование:
  login
  status
  create --title-file <файл> --body-file <файл> [--type <тип>] [--project <код>] [--assignee me|<логин>] [--parent <KEY-N>] [--sprint <имя>] [--dry-run | --no-dry-run]
  transition <ключ> [--to in-progress|review|testing | --status "<название статуса>"] [--assignee <email> | --assignee-reporter | --assignee-self] [--dry-run | --no-dry-run]
  worklog <ключ> [--timeline <файл>] [--dev-minutes N] [--rework-minutes N] [--waiting-minutes N] [--confirm] [--dry-run | --no-dry-run]
  after-merge --head-ref <ветка> [--title <заголовок PR>] [--stack-open <N,N|"">] [--tester-email <email>] [--no-assignee] [--dry-run | --no-dry-run]
  get <ключ> [--with-description] [--with-attachments] [--with-subtasks] [--with-comments]
  comment <ключ> --body-file <файл> [--dry-run | --no-dry-run]
  edit <ключ> [--title-file <файл>] [--body-file <файл>] [--dry-run | --no-dry-run]
  draft split <черновик.md> [--out-dir <каталог>]
  draft lint <файл> [--kind issue|markup]
  batch inspect --manifest <файл>
  batch create --manifest <файл> --confirm <fingerprint> [--no-dry-run]
  batch status <id>
  batch reconcile <id> <шаг> --key <КЛЮЧ> | --absent   (только записывает результат шага; очередь продолжает batch resume)
  batch resume <id> [--manifest <файл> --confirm <fingerprint>] [--no-dry-run]
Настройки — .claude/dev-conventions.json в текущем каталоге: jira.baseUrl, jira.defaultIssueType, jira.dryRun, ticketPrefix.
--dry-run открывает видимое окно и проверяет операцию без сохранения.
jira.dryRun: true включает пробный запуск по умолчанию. Флаг --no-dry-run включает реальную операцию.
Команды draft работают только с файлами: к Jira не обращаются, настройки не читают.`

interface CreateArgs {
  title: string
  body: string
  dryRun: boolean | undefined
  project?: string
  type?: string
  assignee?: string
  parent?: string
  sprint?: string
}

const VALUE_FLAGS = ['title-file', 'body-file', 'type', 'project', 'assignee', 'parent', 'sprint']
const SWITCH_FLAGS = ['dry-run', 'no-dry-run']

export const usageError = (message: string): CliError => new CliError(`${message}\n${USAGE}`, EXIT.FAILURE)

function dryRunFlag(switches: ReadonlySet<string>): boolean | undefined {
  if (switches.has('dry-run') && switches.has('no-dry-run')) throw usageError('--dry-run и --no-dry-run нельзя использовать вместе')
  if (switches.has('dry-run')) return true
  if (switches.has('no-dry-run')) return false
}

export const TRANSITION_TARGETS = ['in-progress', 'review', 'testing'] as const
export type TransitionTarget = (typeof TRANSITION_TARGETS)[number]

const EMAIL = /^[^\s@]+@[^\s@]+$/

function requireIssueKey(key: string | undefined): string {
  if (!key || !isIssueKey(key)) throw usageError('Укажите ключ задачи Jira вида ABC-123.')
  return key
}

function requireEmail(value: string | undefined, flag: string): string {
  if (!value || !EMAIL.test(value)) throw usageError(`${flag} принимает email, например petrov@example.com`)
  return value
}

export function parseTransitionArgs(argv: string[]): { key: string; dryRun?: boolean; target: TransitionTarget; statusName?: string; assignee?: string; assignReporter?: true; assignSelf?: true } {
  const [key, ...flags] = argv
  const issueKey = requireIssueKey(key)
  const switches = new Set<string>()
  let target: TransitionTarget = 'in-progress'
  let assignee: string | undefined
  let statusName: string | undefined
  let toSeen = false
  let assignReporter = false
  let assignSelf = false
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index]
    if (!flag.startsWith('--')) throw usageError(`лишний аргумент «${flag}»`)
    const name = flag.slice(2)
    if (name === 'status') {
      const value = flags[++index]?.trim()
      if (!value || value.startsWith('--')) throw usageError('--status принимает название статуса, например "Доработка"')
      statusName = value
      continue
    }
    if (name === 'to') {
      toSeen = true
      const value = flags[++index]
      if (!TRANSITION_TARGETS.includes(value as TransitionTarget)) throw usageError(`--to принимает: ${TRANSITION_TARGETS.join(', ')}`)
      target = value as TransitionTarget
      continue
    }
    if (name === 'assignee-reporter') {
      assignReporter = true
      continue
    }
    if (name === 'assignee-self') {
      assignSelf = true
      continue
    }
    if (name === 'assignee') {
      assignee = requireEmail(flags[++index], '--assignee')
      continue
    }
    if (!SWITCH_FLAGS.includes(name)) throw usageError(`неизвестный флаг ${flag}`)
    switches.add(name)
  }
  if (statusName && toSeen) throw usageError('--to и --status взаимоисключающие')
  if ([assignee, assignReporter, assignSelf].filter(Boolean).length > 1) throw usageError('--assignee, --assignee-reporter и --assignee-self взаимоисключающие')
  return { key: issueKey, dryRun: dryRunFlag(switches), target, ...(statusName ? { statusName } : {}), ...(assignee ? { assignee } : {}), ...(assignReporter ? { assignReporter: true as const } : {}), ...(assignSelf ? { assignSelf: true as const } : {}) }
}

export function parseCreateArgs(argv: string[], readFile: (path: string) => string): CreateArgs {
  const flags: Record<string, string> = {}
  const switches = new Set<string>()
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (!arg.startsWith('--')) throw usageError(`лишний аргумент «${arg}»`)
    const name = arg.slice(2)
    if (SWITCH_FLAGS.includes(name)) {
      switches.add(name)
      continue
    }
    if (!VALUE_FLAGS.includes(name)) throw usageError(`неизвестный флаг --${name}`)
    const value = argv[++index]
    if (value === undefined) throw usageError(`у флага --${name} нет значения`)
    flags[name] = value
  }
  const dryRun = dryRunFlag(switches)
  const titlePath = flags['title-file']
  const bodyPath = flags['body-file']
  if (!titlePath) throw usageError('нужен --title-file')
  if (!bodyPath) throw usageError('нужен --body-file')
  const title = readInput(titlePath, readFile).trim()
  if (!title) throw usageError(`файл названия ${titlePath} пуст`)
  return {
    title,
    body: readInput(bodyPath, readFile).trimEnd(),
    dryRun,
    project: flags.project,
    type: flags.type,
    assignee: flags.assignee,
    parent: flags.parent,
    sprint: flags.sprint,
  }
}

function readInput(path: string, readFile: (path: string) => string): string {
  try {
    return readFile(path)
  } catch (error) {
    const failure = usageError(`не удалось прочитать файл ${path}${technicalCode(error) ? ` (${technicalCode(error)})` : ''}`)
    failure.stage = 'read'
    throw failure
  }
}

export function parseAfterMergeArgs(argv: string[]): { headRef: string; title: string; testerEmail?: string; noAssignee: boolean; stackOpen: number[]; dryRun?: boolean } {
  const values: Record<string, string> = {}
  const switches = new Set<string>()
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]
    if (!flag.startsWith('--')) throw usageError(`лишний аргумент «${flag}»`)
    const name = flag.slice(2)
    if (['head-ref', 'title', 'tester-email', 'stack-open'].includes(name)) {
      const value = argv[++index]
      if (value === undefined) throw usageError(`у флага ${flag} нет значения`)
      values[name] = value
      continue
    }
    if (![...SWITCH_FLAGS, 'no-assignee'].includes(name)) throw usageError(`неизвестный флаг ${flag}`)
    switches.add(name)
  }
  if (!values['head-ref']) throw usageError('нужен --head-ref')
  // Значение берётся из вывода успешного `pr merge --confirm`; без него слияние не подтверждено, Jira трогать нельзя.
  if (values['stack-open'] === undefined) throw usageError('нужен --stack-open из вывода успешного pr merge --confirm (пустая строка, если стека нет)')
  const testerEmail = values['tester-email']
  if (testerEmail !== undefined) requireEmail(testerEmail, '--tester-email')
  if (testerEmail !== undefined && switches.has('no-assignee')) throw usageError('--tester-email и --no-assignee нельзя использовать вместе')
  return {
    headRef: values['head-ref'],
    title: values.title ?? '',
    ...(testerEmail ? { testerEmail } : {}),
    noAssignee: switches.has('no-assignee'),
    stackOpen: parseStackOpen(values['stack-open']),
    dryRun: dryRunFlag(switches),
  }
}

function parseStackOpen(value: string | undefined): number[] {
  if (!value?.trim()) return []
  const numbers = value.split(',').map(part => Number(part.trim()))
  if (numbers.some(number => !Number.isInteger(number) || number <= 0)) throw usageError('--stack-open: номера PR через запятую')
  return numbers
}

export function parseGetArgs(argv: string[]): { key: string; withDescription: boolean; withAttachments: boolean; withSubtasks: boolean; withComments: boolean } {
  const [key, ...rest] = argv
  const issueKey = requireIssueKey(key)
  const extra = rest.filter(arg => arg !== '--with-description' && arg !== '--with-attachments' && arg !== '--with-subtasks' && arg !== '--with-comments')
  if (extra.length > 0) throw usageError(`лишний аргумент «${extra[0]}»`)
  return { key: issueKey, withDescription: rest.includes('--with-description'), withAttachments: rest.includes('--with-attachments'), withSubtasks: rest.includes('--with-subtasks'), withComments: rest.includes('--with-comments') }
}

export type DraftArgs =
  | { action: 'split'; file: string; outDir?: string }
  | { action: 'lint'; file: string; kind: 'issue' | 'markup' }

export function parseDraftArgs(argv: string[]): DraftArgs {
  const [action, file, ...flags] = argv
  if (action !== 'split' && action !== 'lint') throw usageError('draft принимает split или lint.')
  if (!file || file.startsWith('--')) throw usageError('Укажите файл черновика.')
  let outDir: string | undefined
  let kind: 'issue' | 'markup' = 'issue'
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index]
    if (action === 'split' && flag === '--out-dir') {
      outDir = flags[++index]
      if (!outDir) throw usageError('у флага --out-dir нет значения')
    } else if (action === 'lint' && flag === '--kind') {
      const value = flags[++index]
      if (value !== 'issue' && value !== 'markup') throw usageError('--kind принимает: issue, markup')
      kind = value
    } else {
      throw usageError(`неизвестный аргумент «${flag}»`)
    }
  }
  return action === 'split' ? { action, file, ...(outDir ? { outDir } : {}) } : { action, file, kind }
}

// Разбор флагов вида «--имя значение» и общих переключателей пробного запуска для команд над существующей задачей.
function collectFlags(flags: string[], valueNames: readonly string[]): { values: Record<string, string>; dryRun: boolean | undefined } {
  const values: Record<string, string> = {}
  const switches = new Set<string>()
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index]
    if (!flag.startsWith('--')) throw usageError(`лишний аргумент «${flag}»`)
    const name = flag.slice(2)
    if (SWITCH_FLAGS.includes(name)) {
      switches.add(name)
      continue
    }
    if (!valueNames.includes(name)) throw usageError(`неизвестный флаг ${flag}`)
    const value = flags[++index]
    if (value === undefined) throw usageError(`у флага ${flag} нет значения`)
    values[name] = value
  }
  return { values, dryRun: dryRunFlag(switches) }
}

export function parseCommentArgs(argv: string[], readFile: (path: string) => string): { key: string; body: string; dryRun: boolean | undefined } {
  const [key, ...flags] = argv
  const issueKey = requireIssueKey(key)
  const { values, dryRun } = collectFlags(flags, ['body-file'])
  const path = values['body-file']
  if (!path) throw usageError('нужен --body-file')
  const body = readInput(path, readFile).trimEnd()
  if (!body.trim()) throw usageError(`файл комментария ${path} пуст`)
  return { key: issueKey, body, dryRun }
}

export function parseEditArgs(argv: string[], readFile: (path: string) => string): { key: string; title?: string; body?: string; dryRun: boolean | undefined } {
  const [key, ...flags] = argv
  const issueKey = requireIssueKey(key)
  const { values, dryRun } = collectFlags(flags, ['title-file', 'body-file'])
  const titlePath = values['title-file']
  const bodyPath = values['body-file']
  if (!titlePath && !bodyPath) throw usageError('нужен --title-file или --body-file')
  let title: string | undefined
  let body: string | undefined
  if (titlePath) {
    title = readInput(titlePath, readFile).trim()
    if (!title) throw usageError(`файл названия ${titlePath} пуст`)
  }
  if (bodyPath) {
    body = readInput(bodyPath, readFile).trimEnd()
    if (!body.trim()) throw usageError(`файл описания ${bodyPath} пуст`)
  }
  return { key: issueKey, title, body, dryRun }
}

export type BatchArgs =
  | { action: 'inspect'; manifest: string }
  | { action: 'create'; manifest: string; confirm: string; dryRun?: boolean }
  | { action: 'status'; id: string }
  | { action: 'reconcile'; id: string; step: string; key?: string; absent?: boolean }
  | { action: 'resume'; id: string; manifest?: string; confirm?: string; dryRun?: boolean }

// Разбор подкоманды batch: ровно значения manifest/id/confirm/reconcile из контракта интерфейсов.
export function parseBatchArgs(argv: string[]): BatchArgs {
  const [action, ...rest] = argv
  const allowed: Record<string, string[]> = { inspect: ['manifest'], create: ['manifest','confirm','no-dry-run'], status: [],
    reconcile: ['key','absent'], resume: ['manifest','confirm','no-dry-run'] }
  const flags = new Map<string,string>()
  const positionals: string[] = []
  const switches = new Set<string>()
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]
    if (!token.startsWith('--')) { positionals.push(token); continue }
    const name = token.slice(2)
    if (!allowed[action]?.includes(name) || flags.has(name)) throw usageError(`Лишний аргумент ${token}.`)
    const value = ['absent','no-dry-run'].includes(name) ? 'yes' : rest[++i]
    if (!value || value.startsWith('--')) throw usageError(`Нет значения для ${token}.`)
    flags.set(name,value)
    if (name === 'dry-run' || name === 'no-dry-run') switches.add(name)
  }
  const dryRun = dryRunFlag(switches)
  const count = action === 'reconcile' ? 2 : ['status','resume'].includes(action) ? 1 : 0
  if (positionals.length !== count) throw usageError('Неверные позиционные аргументы batch.')
  const flagValue = (name: string) => flags.get(name)
  if (action === 'inspect') {
    const manifest = flagValue('manifest')
    if (!manifest) throw usageError('batch inspect требует --manifest <файл>')
    return { action, manifest }
  }
  if (action === 'create') {
    const manifest = flagValue('manifest')
    const confirm = flagValue('confirm')
    if (!manifest) throw usageError('batch create требует --manifest <файл>')
    if (!confirm) throw usageError('batch create требует --confirm <fingerprint>')
    return { action, manifest, confirm, ...(dryRun !== undefined ? { dryRun } : {}) }
  }
  if (action === 'status') {
    const id = positionals[0]
    if (!id) throw usageError('batch status требует <id>')
    return { action, id }
  }
  if (action === 'reconcile') {
    const [id, step] = positionals
    if (!id || !step) throw usageError('batch reconcile требует <id> <шаг>')
    const absent = rest.includes('--absent')
    const key = flagValue('key')
    if (!absent && !key) throw usageError('batch reconcile требует --key <КЛЮЧ> или --absent')
    if (absent && key) throw usageError('--key и --absent взаимоисключающие')
    if (key) requireIssueKey(key)
    return { action, id, step, ...(key ? { key } : {}), ...(absent ? { absent: true } : {}) }
  }
  if (action === 'resume') {
    const id = positionals[0]
    if (!id) throw usageError('batch resume требует <id>')
    const manifest = flagValue('manifest')
    const confirm = flagValue('confirm')
    if ((manifest && !confirm) || (!manifest && confirm)) throw usageError('batch resume с --manifest требует --confirm')
    return { action, id, ...(manifest ? { manifest, confirm } : {}), ...(dryRun !== undefined ? { dryRun } : {}) }
  }
  throw usageError('batch принимает inspect, create, status, reconcile или resume.')
}

const MINUTE_FLAGS = { 'dev-minutes': 'development', 'rework-minutes': 'rework', 'waiting-minutes': 'waiting' } as const

export function parseWorklogArgs(argv: string[]): { key: string; timeline?: string; confirm: boolean; dryRun?: boolean; overrides: Partial<Record<Part, number>> } {
  const [key, ...flags] = argv
  const issueKey = requireIssueKey(key)
  const { values, dryRun } = collectFlags(flags.filter(flag => flag !== '--confirm'), ['timeline', ...Object.keys(MINUTE_FLAGS)])
  const overrides: Partial<Record<Part, number>> = {}
  for (const [name, part] of Object.entries(MINUTE_FLAGS)) {
    const value = values[name]
    if (value === undefined) continue
    if (!/^\d+$/.test(value)) throw usageError(`--${name} принимает целое число минут`)
    overrides[part] = Number(value)
  }
  return { key: issueKey, timeline: values.timeline, confirm: flags.includes('--confirm'), dryRun, overrides }
}
