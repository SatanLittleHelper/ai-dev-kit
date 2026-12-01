import type { Page } from 'playwright-core'
import { visibleError } from '../browser.mts'
import { issueUrl } from '../config.mts'
import type { JiraConfig } from '../config.mts'
import { CliError, firstLine, unknownState, step } from '../errors.mts'
import { commentSel as sel, transitionSel } from '../selectors.mts'
import { readIssue } from './transition-issue.mts'

interface CommentRequest {
  key: string
  body: string
  config: JiraConfig
  dryRun: boolean
  timeoutMs: number
  // В пробном запуске ждёт, пока пользователь закроет видимое окно.
  pause?(): Promise<void>
}

interface CommentResult {
  key: string
  url: string
  result: 'commented' | 'dry-run'
}

export async function commentIssue(page: Page, request: CommentRequest): Promise<CommentResult> {
  const { key, body, config } = request
  const url = issueUrl(config.baseUrl, key)
  page.setDefaultTimeout(request.timeoutMs)
  page.setDefaultNavigationTimeout(request.timeoutMs)

  await readIssue(page, url, key)
  await step('open', 'Открытие', `формы комментария ${key}`, async () => { await sel.link(page).click(); await sel.field(page).waitFor() })
  // Visual-редактор искажает Wiki Markup — пишем в режиме Text, если вкладка есть.
  await step('fill', 'Заполнение', `комментария к ${key}`, async () => {
    if (await sel.textTab(page).isVisible()) await sel.textTab(page).click()
    await sel.field(page).fill(body)
  })
  if (request.dryRun) {
    await request.pause?.()
    return { key, url, result: 'dry-run' }
  }

  // Количество совпадающих комментариев позволяет подтвердить новую запись после перезагрузки.
  const matching = () => sel.comments(page).filter({ hasText: body })
  const before = await matching().count()
  let clickError: unknown
  try { await sel.submit(page).click() } catch (error) { clickError = error }
  let waitError = ''
  if (!clickError) {
    try { await matching().nth(before).or(transitionSel.error(page)).first().waitFor() }
    catch (error) { waitError = firstLine(error) }
  }
  const observation = await visibleError(transitionSel.error(page))
  let verified = false
  let verificationError = ''
  try { await readIssue(page, url, key); verified = await matching().count() > before }
  catch (error) { verificationError = error instanceof CliError ? error.message : firstLine(error) }
  if (!verified) {
    const detail = observation.text || observation.failure || (clickError ? firstLine(clickError) : waitError || 'публикация не подтверждена')
    const verification = verificationError ? ` Проверка карточки: ${verificationError}.` : ''
    throw unknownState(`Комментарий к ${key}: ${detail}.${verification}`, clickError ? 'submit' : 'confirmation')
  }
  return { key, url, result: 'commented' }
}
