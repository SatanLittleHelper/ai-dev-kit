import type { Page } from 'playwright-core'
import { visibleError } from '../browser.mts'
import { issueUrl } from '../config.mts'
import type { JiraConfig } from '../config.mts'
import { CliError, firstLine, unknownState, step } from '../errors.mts'
import { editSel as sel, transitionSel } from '../selectors.mts'
import { closeEditDialog, openEditDialog } from './issue-fields.mts'
import { readIssue } from './transition-issue.mts'

type Field = 'title' | 'description'

interface EditRequest {
  key: string
  title?: string
  body?: string
  config: JiraConfig
  dryRun: boolean
  timeoutMs: number
  // В пробном запуске ждёт, пока пользователь закроет видимое окно.
  pause?(): Promise<void>
}

interface EditResult {
  key: string
  url: string
  result: 'edited' | 'unchanged' | 'dry-run'
  changed: Field[]
}

const normalize = (value: string): string => value.replace(/\r\n/g, '\n').trimEnd()

// Меняет только переданные поля и только те, что отличаются от текущих.
export async function editIssue(page: Page, request: EditRequest): Promise<EditResult> {
  const { key, title, body, config } = request
  const url = issueUrl(config.baseUrl, key)
  page.setDefaultTimeout(request.timeoutMs)
  page.setDefaultNavigationTimeout(request.timeoutMs)

  await readIssue(page, url, key)
  await step('open', 'Открытие', `формы редактирования ${key}`, () => openEditDialog(page))
  const changed: Field[] = []
  if (title !== undefined && normalize(await sel.summaryField(page).inputValue()) !== normalize(title)) changed.push('title')
  if (body !== undefined && normalize(await sel.descriptionField(page).inputValue()) !== normalize(body)) changed.push('description')
  if (changed.length === 0) {
    await closeEditDialog(page)
    return { key, url, result: 'unchanged', changed }
  }
  await step('fill', 'Заполнение', `полей задачи ${key}`, async () => {
    if (changed.includes('title')) await sel.summaryField(page).fill(title!)
    if (changed.includes('description')) await sel.descriptionField(page).fill(body!)
  })
  if (request.dryRun) {
    await request.pause?.()
    return { key, url, result: 'dry-run', changed }
  }

  // После попытки сохранения проверяем карточку, не отправляя форму повторно.
  let clickError: unknown
  try { await sel.submit(page).click() } catch (error) { clickError = error }
  if (!clickError) await sel.dialog(page).waitFor({ state: 'hidden' }).catch(() => undefined)
  const observation = await visibleError(transitionSel.error(page))
  const verified: Field[] = []
  let verificationError = ''
  try {
    await readIssue(page, url, key)
    await openEditDialog(page)
    for (const field of changed) {
      try {
        const actual = field === 'title' ? await sel.summaryField(page).inputValue() : await sel.descriptionField(page).inputValue()
        const expected = field === 'title' ? title! : body!
        if (normalize(actual) === normalize(expected)) verified.push(field)
      } catch (error) { verificationError = firstLine(error) }
    }
    await closeEditDialog(page)
  } catch (error) { verificationError = error instanceof CliError ? error.message : firstLine(error) }
  if (verified.length !== changed.length) {
    const detail = observation.text || observation.failure || (clickError ? firstLine(clickError) : 'значения на карточке не подтверждены')
    const checked = verified.length ? ` Подтверждены поля: ${verified.join(', ')}.` : ''
    const verification = verificationError ? ` Проверка карточки: ${verificationError}.` : ''
    throw unknownState(`Задача ${key}, поля ${changed.join(', ')}: ${detail}.${checked}${verification}`, clickError ? 'submit' : 'confirmation')
  }
  return { key, url, result: 'edited', changed }
}
