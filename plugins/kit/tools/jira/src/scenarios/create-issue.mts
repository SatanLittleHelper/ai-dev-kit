import type { Locator, Page, Request } from 'playwright-core'
import { openJira } from '../browser.mts'
import { issueUrl } from '../config.mts'
import { CliError, EXIT, firstLine, step } from '../errors.mts'
import { sel } from '../selectors.mts'
import { keyAtStart } from '../issue-key.mts'
import { choose, notFound } from '../choose.mts'

interface ResolvedRequest {
  project: string
  type: string
  title: string
  body: string
  assignee?: string
  parent?: string
  sprint?: string
  dryRun?: boolean
}

interface DryRunResult {
  dryRun: true
  project: string
  type: string
  title: string
}

interface CreatedIssue {
  key: string
  url: string
}

interface CreateContext {
  baseUrl: string
  timeoutMs: number
  progress(message: string): void
  // Вызывается в пробном запуске после заполнения формы: в видимом окне ждёт, пока пользователь его закроет.
  pause?(): Promise<void>
  // Пакетный вызывающий сохраняет key/url сразу после распознавания, до проверки открытия страницы.
  onCreated?(key: string, url: string): Promise<void> | void
  // Для пакета false: страницу открытия проверяет отдельный verifyParent, чтобы не глотать unknown до save.
  verifyOpens?: boolean
  // Для пакетной отправки один клик предотвращает повторный POST при задержке браузерного обработчика.
  retryCreateClick?: boolean
}

async function chooseType(page: Page, dialog: Locator, type: string): Promise<void> {
  const select = sel.field(dialog, 'Issue Type')
  // В Jira Server тип выбирается в поле с подсказками, а не в нативном select.
  if (await select.evaluate(node => node.tagName) !== 'SELECT') {
    await choose(page, select, type, label => label === type, 'Тип задачи')
    return
  }
  const labels = (await select.locator('option').allInnerTexts()).map(label => label.trim())
  if (!labels.includes(type)) throw notFound('Тип задачи', type)
  await select.selectOption({ label: type })
}

async function fillOptionalFields(page: Page, dialog: Locator, request: ResolvedRequest, context: CreateContext): Promise<void> {
  if (request.assignee === 'me') {
    context.progress('Исполнитель: я')
    await step('fill', 'Выбор', 'исполнителя', () => sel.assignToMe(dialog).click())
  } else if (request.assignee) {
    context.progress(`Исполнитель ${request.assignee}`)
    await step('fill', 'Выбор', 'исполнителя', () => choose(page, sel.field(dialog, 'Assignee'), request.assignee!, label => label.endsWith(`(${request.assignee})`), 'Исполнитель'))
  }
  if (request.parent) {
    context.progress(`Родитель ${request.parent}`)
    await step('fill', 'Выбор', 'родительской задачи', () => choose(page, sel.field(dialog, 'Parent'), request.parent!, label => label === request.parent || label.startsWith(`${request.parent} `), 'Родитель'))
  }
  if (request.sprint) {
    context.progress(`Спринт ${request.sprint}`)
    await step('fill', 'Выбор', 'спринта', () => choose(page, sel.field(dialog, 'Sprint'), request.sprint!, label => label === request.sprint, 'Спринт'))
  }
}

const unknownState = (reason: string, stage: string): CliError => new CliError(`${reason} Состояние неизвестно, проверьте Jira. Проверьте проект по заголовку перед повтором.`, EXIT.UNKNOWN, stage)

async function verifyOpens(page: Page, key: string, url: string, context: CreateContext): Promise<void> {
  try {
    const response = await page.goto(url)
    if (!response?.ok() || !(await sel.issueHeading(page, key).isVisible())) context.progress(`Предупреждение: задача ${key} создана, но страница ${url} не подтвердилась.`)
  } catch (error) {
    context.progress(`Предупреждение: задача ${key} создана, но страница ${url} не открылась (${firstLine(error)}).`)
  }
}

// Пока форма догружает фоновые запросы после смены проекта или типа, клик по Create может потеряться без POST.
const POST_WAIT_MS = 2_000
const CLICK_ATTEMPTS = 3

// Клик без POST ничего не отправил, поэтому его безопасно повторить. После ушедшего POST повторов нет.
async function clickCreate(page: Page, dialog: Locator, retry = true): Promise<void> {
  let posted = false
  const onRequest = (req: Request): void => { if (req.method() === 'POST') posted = true }
  page.on('request', onRequest)
  try {
    for (let attempt = 1; attempt <= (retry ? CLICK_ATTEMPTS : 1) && !posted; attempt++) {
      await sel.submitButton(dialog).click()
      const deadline = Date.now() + POST_WAIT_MS
      while (!posted && Date.now() < deadline) await page.waitForTimeout(50)
    }
  } finally {
    page.off('request', onRequest)
  }
}

async function submit(page: Page, dialog: Locator, context: CreateContext): Promise<CreatedIssue> {
  // После ушедшего POST повторов нет; результаты клика и ожидания различаются.
  try { await clickCreate(page, dialog, context.retryCreateClick !== false) } catch (error) {
    throw unknownState(`Клик по кнопке Create: ${firstLine(error)}.`, 'submit')
  }
  try {
    const link = sel.createdLink(page).filter({ visible: true })
    const errors = sel.formError(dialog).or(sel.errorAlert(page).filter({ visible: true }))
    await link.or(errors).first().waitFor()
    if (await link.isVisible()) {
      const key = keyAtStart((await link.innerText()).trim())
      if (!key) throw unknownState('В ссылке на созданную задачу не распознан ключ.', 'confirmation')
      const url = issueUrl(context.baseUrl, key)
      await context.onCreated?.(key, url)
      if (context.verifyOpens !== false) await verifyOpens(page, key, url, context)
      return { key, url }
    }
    const reason = (await errors.first().innerText()).trim().slice(0, 500)
    throw unknownState(`Jira показала ошибку формы: ${reason}.`, 'confirmation')
  } catch (error) {
    if (error instanceof CliError) throw error
    throw unknownState(`Ожидание ссылки на задачу или сообщения Jira: ${firstLine(error)}.`, 'confirmation')
  }
}

export async function createIssue(page: Page, context: CreateContext, request: ResolvedRequest): Promise<CreatedIssue | DryRunResult> {
  page.setDefaultTimeout(context.timeoutMs)
  context.progress('Открываю Jira')
  await openJira(page, context.baseUrl)
  const dialog = sel.dialog(page)
  await step('open', 'Открытие', 'диалога создания', async () => { await sel.openCreate(page).click(); await dialog.waitFor() })
  context.progress(`Проект ${request.project}`)
  await step('fill', 'Выбор', 'проекта', () => choose(page, sel.field(dialog, 'Project'), request.project, label => label.endsWith(`(${request.project})`), 'Проект'))
  await step('fill', 'Выбор', 'типа задачи', () => chooseType(page, dialog, request.type))
  await step('fill', 'Заполнение', 'названия', () => sel.field(dialog, 'Summary').fill(request.title))
  // Visual-редактор искажает Wiki Markup — вводим описание в режиме Text.
  await step('fill', 'Заполнение', 'описания', async () => { await sel.tab(dialog, 'Text').click(); await sel.field(dialog, 'Description').fill(request.body) })
  await fillOptionalFields(page, dialog, request, context)
  if (request.dryRun) {
    context.progress('Пробный запуск: Create не нажимаю, ничего не сохраняется')
    await context.pause?.()
    return { dryRun: true, project: request.project, type: request.type, title: request.title }
  }
  context.progress('Нажимаю Create')
  return submit(page, dialog, context)
}
