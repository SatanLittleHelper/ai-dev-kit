import type { ElementHandle, Locator, Page } from 'playwright-core'
import { assertJiraSession, visibleError } from '../browser.mts'
import { issueUrl } from '../config.mts'
import type { JiraConfig } from '../config.mts'
import { CliError, EXIT, firstLine, step } from '../errors.mts'
import { transitionSel as sel } from '../selectors.mts'
import { JIRA_STATUS } from '../statuses.mts'
import { assignIssue } from './assign-issue.mts'
import { readDetails } from '../issue-details.mts'
import type { IssueDetails } from '../issue-details.mts'

type Target = 'in-progress' | 'review' | 'testing'
type AlreadyThere = 'already-in-progress' | 'already-in-review' | 'already-in-testing' | 'already-in-status'

const TARGETS: Record<Target, { names: readonly string[]; already: AlreadyThere }> = {
  'in-progress': { names: [JIRA_STATUS.IN_PROGRESS, 'In Progress'], already: 'already-in-progress' },
  review: { names: [JIRA_STATUS.REVIEW, 'Review'], already: 'already-in-review' },
  testing: { names: [JIRA_STATUS.TESTING, 'Testing'], already: 'already-in-testing' },
}
const normalize = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase()
const matches = (value: string, names: readonly string[]): boolean => names.some(name => normalize(value) === normalize(name))

interface Request {
  target?: Target
  statusName?: string
  assignee?: string
  assignReporter?: boolean
  assignSelf?: boolean
  key: string
  config: JiraConfig
  dryRun: boolean
  timeoutMs: number
  pause?(): Promise<void>
}

interface TransitionResult extends IssueDetails {
  key: string
  url: string
  status: 'transitioned' | AlreadyThere | 'dry-run'
  issueStatus: string
  assignee?: string
}

async function readLoggedInUser(page: Page): Promise<string | undefined> {
  const login = await page.evaluate(() => (globalThis as { AJS?: { params?: { loggedInUser?: unknown } } }).AJS?.params?.loggedInUser)
  return typeof login === 'string' && login.trim() ? login.trim() : undefined
}

async function assertIssue(page: Page, url: string, key: string, available = true, status?: number): Promise<void> {
  assertJiraSession(page, url)
  const expected = new URL(url)
  const actual = new URL(page.url())
  const issueKey = sel.issueKey(page, key).filter({ visible: true }).first()

  if (!available || actual.origin !== expected.origin || actual.pathname.replace(/\/$/, '') !== expected.pathname ||
      (await issueKey.innerText().catch(() => '')).trim() !== key) {
    throw new CliError(`Карточка ${key} не найдена по ожидаемому адресу${status ? ` (HTTP ${status})` : ''}.`, EXIT.NOT_FOUND, 'navigation')
  }
}

export async function readIssue(page: Page, url: string, key: string): Promise<{ status: string; locator: Locator }> {
  const response = await step('navigation', 'Открытие', `карточки ${key}`, () => page.goto(url))
  assertJiraSession(page, url)
  if (response && !response.ok() && response.status() !== 404) throw new CliError(`Карточка ${key}: HTTP ${response.status()}.`, EXIT.FAILURE, 'navigation')
  await assertIssue(page, url, key, response?.ok() ?? false, response?.status() === 404 ? 404 : undefined)

  const locator = sel.classicStatus(page).or(sel.statusMenuTrigger(page)).filter({ visible: true })
  await step('read', 'Чтение', `статуса задачи ${key}`, () => locator.first().waitFor())
  const current = await sel.classicStatus(page).isVisible() ? sel.classicStatus(page) : sel.statusMenuTrigger(page)
  return { status: (await current.innerText()).trim(), locator: current }
}

async function availableActions(page: Page): Promise<Locator> {
  const classic = sel.classicActions(page)
  const trigger = sel.statusMenuTrigger(page)
  if (!await trigger.isVisible()) return classic.filter({ visible: true })
  const menuId = await trigger.getAttribute('aria-controls') ?? await trigger.getAttribute('aria-owns')
  if (!menuId) return classic.filter({ visible: true })

  await trigger.click()
  const menu = sel.menu(page, menuId)
  await menu.waitFor()
  const items = sel.menuActions(menu)
  // Jira заполняет раскрытое меню асинхронно.
  await items.first().waitFor().catch(() => undefined)
  return classic.or(items).filter({ visible: true })
}

type Action = ElementHandle<HTMLElement | SVGElement>

function describeAction(action: Action) {
  return action.evaluate((node, selectors) => ({
    label: node.querySelector(selectors.label)?.textContent ?? node.textContent ?? '',
    destination: node.querySelector(selectors.status)?.textContent ?? '',
    href: node.getAttribute('href'),
  }), { label: sel.menuActionLabel, status: sel.menuActionStatus })
}

async function chooseAction(page: Page, request: Request, statusNames: readonly string[], currentStatus: string) {
  const actions = await (await availableActions(page)).elementHandles()
  const labels = await Promise.all(actions.map(describeAction))
  const preferred = !request.statusName && (request.target ?? 'in-progress') === 'in-progress' ? request.config.inProgressTransition : undefined
  const found = labels.flatMap(({ label, destination }, index) => {
    const targetMatches = destination !== '' && matches(destination, statusNames)
    if (destination && !targetMatches) return []
    if (preferred) return matches(label, [preferred]) ? [index] : []
    return targetMatches || matches(label, statusNames) ? [index] : []
  })
  const names = statusNames.join(' / ')
  if (found.length === 0) {
    const reachable = labels.filter(({ destination }) => destination !== '').map(({ label, destination }) => `«${destination}» (переход «${label}»)`)
    const hint = reachable.length > 0
      ? `Из статуса «${currentStatus}» доступны: ${reachable.join(', ')}. Прямого перехода нет: идите по цепочке — выполните переход в промежуточный статус командой «node ${process.argv[1] ?? '<jira CLI>'} transition ${request.key} --status "<статус>" --no-dry-run» (статус из списка выше, ближайший к целевому) и повторите исходную команду. Так по шагу до цели.`
      : `Из статуса «${currentStatus}» ни один переход не виден.`
    throw new CliError(`Переход задачи ${request.key} в «${names}» не найден. ${hint}`, EXIT.NOT_FOUND)
  }
  if (found.length > 1) throw new CliError(`Найдено несколько переходов задачи ${request.key} в «${names}». Уточните jira.inProgressTransition.`, EXIT.FAILURE)
  const [index] = found
  const action = actions[index]
  if (await action.isDisabled()) throw new CliError(`Переход задачи ${request.key} в «${names}» недоступен.`, EXIT.NOT_FOUND)
  return { action, expected: labels[index] }
}

// Статус к этому моменту уже в целевом: при сбое назначения повторная команда сделает только его.
async function assignAfterTransition(page: Page, request: Request, assignee: string | undefined, issueStatus: string): Promise<void> {
  const { key } = request
  if (request.assignReporter && !assignee) {
    throw new CliError(`Переход ${key} в «${issueStatus}» подтверждён. Исполнитель не назначен: автор задачи на карточке не найден.`, EXIT.NOT_FOUND, 'assign.read')
  }
  if (!assignee) return
  try {
    await assignIssue(page, assignee)
  } catch (error) {
    const classified = error instanceof CliError ? error : new CliError(`Ошибка назначения: ${firstLine(error)}.`, EXIT.UNKNOWN, 'confirmation')
    const outcome = classified.code === EXIT.UNKNOWN ? 'Назначение не подтверждено; проверьте исполнителя в Jira.' : 'повторная команда только назначит исполнителя.'
    throw new CliError(`Переход ${key} в «${issueStatus}» подтверждён. ${classified.message} ${outcome}`, classified.code, `assign.${classified.stage ?? 'selection'}`)
  }
}

export async function transitionIssue(page: Page, request: Request): Promise<TransitionResult> {
  const { key, config, dryRun, pause, timeoutMs } = request
  const target = request.target ?? 'in-progress'
  const url = issueUrl(config.baseUrl, key)
  const names = request.statusName ? [request.statusName]
    : target === 'in-progress' && config.inProgressStatus ? [config.inProgressStatus] : TARGETS[target].names
  const already: AlreadyThere = request.statusName ? 'already-in-status' : TARGETS[target].already
  page.setDefaultTimeout(timeoutMs)
  page.setDefaultNavigationTimeout(timeoutMs)

  const initial = await readIssue(page, url, key)
  const details = await readDetails(page, config.bugTypes)
  const self = request.assignSelf ? await readLoggedInUser(page) : undefined
  if (request.assignSelf && !self) {
    throw new CliError(`Не удалось определить текущего пользователя Jira (AJS.params.loggedInUser) на карточке ${key}. Статус не изменён.`, EXIT.NOT_FOUND, 'assign.read')
  }
  const assignee = request.assignSelf ? self : request.assignReporter ? details.reporter?.login : request.assignee
  const extra = { ...details, ...(assignee ? { assignee } : {}) }
  const alreadyThere = matches(initial.status, names)
  const selected = alreadyThere ? null : await step('selection', 'Выбор', `перехода задачи ${key}`, () => chooseAction(page, request, names, initial.status))
  if (dryRun) {
    await pause?.()
    return { key, url, status: 'dry-run', issueStatus: initial.status, ...extra }
  }
  if (!selected) {
    await assignAfterTransition(page, request, assignee, initial.status)
    return { key, url, status: already, issueStatus: initial.status, ...extra }
  }

  await assertIssue(page, url, key)
  const { action, expected } = selected
  const latest = await describeAction(action)
  if (latest.label !== expected.label || latest.destination !== expected.destination || latest.href !== expected.href) {
    throw new CliError(`Меню переходов задачи ${key} изменилось. Повторите команду.`, EXIT.FAILURE)
  }

  let observed = initial.status
  let failure = ''
  let clickError: unknown
  try { await action.click() } catch (error) { clickError = error }
  if (!clickError) {
    try {
      const escaped = names.map(name => name.trim().split(/\s+/).map(RegExp.escape).join('\\s+'))
      const finished = initial.locator.filter({ hasText: new RegExp(`^\\s*(?:${escaped.join('|')})\\s*$`, 'i') })
      await finished.or(sel.error(page)).first().waitFor().catch(() => undefined)
      const observation = await visibleError(sel.error(page))
      failure = observation.text || (observation.failure ? `Чтение сообщения Jira: ${observation.failure}.` : '')
    } catch (error) { failure = `Проверка сообщения Jira: ${firstLine(error)}.` }
  }
  let confirmedStatus: string | undefined
  let verificationError = ''
  try {
    const confirmed = await readIssue(page, url, key)
    observed = confirmed.status
    if (matches(confirmed.status, names)) confirmedStatus = confirmed.status
  } catch (error) { verificationError = error instanceof CliError ? error.message : firstLine(error) }
  if (!confirmedStatus) {
    const reason = failure || (clickError ? `Клик по переходу: ${firstLine(clickError)}.` : 'Результат не подтверждён.')
    const verification = verificationError ? ` Проверка карточки: ${verificationError}` : ''
    throw new CliError(`Не удалось подтвердить переход задачи ${key} в «${names.join(' / ')}». Последний наблюдаемый статус «${observed}». ${reason}${verification}`, EXIT.UNKNOWN, clickError ? 'submit' : 'confirmation')
  }
  await assignAfterTransition(page, request, assignee, confirmedStatus)
  return { key, url, status: 'transitioned', issueStatus: confirmedStatus, ...extra }
}
