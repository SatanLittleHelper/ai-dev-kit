// Предварительная проверка типов/родителя и создание подзадачи через общую форму или карточку родителя.
// В обоих маршрутах ключ распознаётся и сохраняется (onCreated) до чтения самой карточки.
import type { Locator, Page } from 'playwright-core'
import { readIssue } from './transition-issue.mts'
import { openJira } from '../browser.mts'
import { issueUrl } from '../config.mts'
import { CliError, EXIT, firstLine } from '../errors.mts'
import { sel, subtaskSel } from '../selectors.mts'
import { keyAtStart } from '../issue-key.mts'
import { choose, fieldOptions, notFoundWithOptions } from '../choose.mts'

export interface SubtaskRequest {
  baseUrl: string
  project: string
  type: string
  parent: string
  timeoutMs: number
}

export interface SubtaskPreflight {
  project: string
  requestedType: string
  availableTypes: string[]
  parent: string
  route: 'create-dialog' | 'parent-action'
}

interface Context {
  baseUrl: string
  timeoutMs: number
  progress(message: string): void
  onCreated?(key: string, url: string): Promise<void> | void
}

async function selectType(page: Page, field: Locator, type: string): Promise<void> {
  if (await field.evaluate(el => el.tagName === 'SELECT')) await field.selectOption({ label: type })
  else await choose(page, field, type, label => label === type, 'Тип задачи')
}

async function openParentForm(page: Page, request: SubtaskRequest): Promise<Locator | undefined> {
  await readIssue(page, issueUrl(request.baseUrl, request.parent), request.parent)
  const action = subtaskSel.createAction(page).first()
  if (!await action.isVisible()) {
    const more = page.locator('#opsbar-operations_more')
    if (await more.isVisible()) await more.click()
  }
  if (!await action.isVisible()) return undefined
  await action.click()
  const form = subtaskSel.dialog(page)
  await form.waitFor()
  return form
}

export async function inspectSubtask(page: Page, request: SubtaskRequest): Promise<SubtaskPreflight> {
  page.setDefaultTimeout(request.timeoutMs)
  await openJira(page, request.baseUrl)
  await sel.openCreate(page).click()
  const dialog = sel.dialog(page)
  await choose(page, sel.field(dialog,'Project'), request.project, label => label.endsWith(`(${request.project})`), 'Проект')
  const field = sel.field(dialog, 'Issue Type')
  const common = await fieldOptions(page, field)
  let commonAllowed = false
  if (common.includes(request.type)) {
    await selectType(page,field,request.type)
    const parentField = sel.field(dialog, 'Parent')
    if (await parentField.isVisible()) {
      try {
        await choose(page, parentField, request.parent, label => label === request.parent || label.startsWith(request.parent + ' '), 'Родитель')
        commonAllowed = true
      } catch (error) {
        if (!(error instanceof CliError && error.code === EXIT.NOT_FOUND)) throw error
      }
    }
  }
  // Тип с таким же названием в общей форме может быть обычной задачей. Подтверждаем
  // подтип и разрешение в форме выбранного родителя или по явной группе sub-task в общей форме.
  const subtype = commonAllowed && await field.locator('optgroup').evaluateAll((groups, type) =>
    groups.some(g => /sub.?task|подзадач/i.test(g.getAttribute('label') ?? '') && [...g.children].some(o => o.textContent?.trim() === type)), request.type)
  if (subtype) return { project: request.project, requestedType: request.type, availableTypes: common, parent: request.parent, route: 'create-dialog' }
  let form
  try { form = await openParentForm(page, request) }
  catch (error) {
    if (!(error instanceof CliError && error.code === EXIT.NOT_FOUND)) throw error
    throw notFoundWithOptions(`Родитель ${request.parent} или тип подзадачи`, request.type, common)
  }
  const types = form ? await fieldOptions(page,subtaskSel.type(form)) : []
  const availableTypes = [...new Set([...common,...types])]
  if (!form || !types.includes(request.type)) throw notFoundWithOptions(`Тип подзадачи для родителя ${request.parent}`,request.type,availableTypes)
  return { project: request.project, requestedType: request.type, availableTypes, parent: request.parent, route: commonAllowed ? 'create-dialog' : 'parent-action' }
}

// Создание через общую форму: переиспользуем одиночный create-issue с parent и флагом маршрута.
async function createViaDialog(page: Page, context: Context, request: SubtaskRequest, item: { title: string; body: string }): Promise<{ key: string; url: string }> {
  const { createIssue } = await import('./create-issue.mts')
  const result = await createIssue(page, { ...context, verifyOpens: false, retryCreateClick: false }, {
    project: request.project, type: request.type, title: item.title, body: item.body, parent: request.parent,
  })
  if ('dryRun' in result) throw new CliError('Пробный запуск невозможен в пакетном создании.', EXIT.FAILURE, 'submit')
  return result
}

// POST формы родителя: ждём всплывающую ссылку и извлекаем ключ.
async function createdFromParent(page: Page, context: Context): Promise<{ key: string; url: string }> {
  const link = subtaskSel.createdLink(page).filter({ visible: true })
  try {
    await link.first().waitFor({ timeout: context.timeoutMs })
  } catch (error) {
    throw new CliError(`Ожидание ссылки на подзадачу: ${firstLine(error)}. Состояние неизвестно, проверьте Jira.`, EXIT.UNKNOWN, 'confirmation')
  }
  const key = keyAtStart((await link.first().innerText()).trim())
  if (!key) throw new CliError('В ссылке на подзадачу не распознан ключ. Состояние неизвестно.', EXIT.UNKNOWN, 'confirmation')
  const url = issueUrl(context.baseUrl, key)
  await context.onCreated?.(key, url)
  return { key, url }
}

// Создание через карточку родителя: открыть родителя, нажать действие, заполнить тип и форму, отправить POST.
async function createViaParent(page: Page, context: Context, request: SubtaskRequest, preflight: SubtaskPreflight, item: { title: string; body: string }): Promise<{ key: string; url: string }> {
  const dialog = await openParentForm(page,request)
  if (!dialog) throw new CliError('Действие создания подзадачи у родителя больше недоступно.', EXIT.NOT_FOUND, 'fill')
  await selectType(page,subtaskSel.type(dialog),preflight.requestedType)
  await subtaskSel.summary(dialog).fill(item.title)
  const text = dialog.locator('.field-group:has(#description) [data-mode="source"] button')
  if (await text.isVisible()) await text.click()
  await subtaskSel.description(dialog).fill(item.body)
  await subtaskSel.submit(dialog).click()
  return createdFromParent(page, context)
}

export interface SubtaskCreate {
  request: SubtaskRequest
  preflight: SubtaskPreflight
  item: { title: string; body: string }
  context: Context
}

// Точка входа пакетного создания: маршрут берётся из preflight; оба пути сохраняют key через onCreated.
export async function createSubtaskIssue(page: Page, create: SubtaskCreate): Promise<{ key: string; url: string }> {
  page.setDefaultTimeout(create.request.timeoutMs)
  const { request, preflight, item, context } = create
  return preflight.route === 'parent-action'
    ? createViaParent(page, context, request, preflight, item)
    : createViaDialog(page, context, request, item)
}
