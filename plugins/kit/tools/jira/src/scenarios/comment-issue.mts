import type { Page } from 'playwright-core'
import { visibleError } from '../browser.mts'
import { issueUrl } from '../config.mts'
import type { JiraConfig } from '../config.mts'
import { CliError, firstLine, unknownState, step } from '../errors.mts'
import { readFields } from '../issue-rest.mts'
import { commentSel as sel, transitionSel } from '../selectors.mts'
import { readIssue } from './transition-issue.mts'

const POLL_MS = 500
const normalize = (value: string): string => value.replace(/\r\n/g, '\n').trim()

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

  // Страница показывает отрисованную разметку, поэтому публикацию подтверждает только исходный текст из REST.
  const matching = async (): Promise<number> => {
    const { comment } = await readFields(page, { baseUrl: config.baseUrl, key, timeoutMs: request.timeoutMs }, ['comment'])
    return (comment?.comments ?? []).filter(entry => normalize(entry.body) === normalize(body)).length
  }
  const before = await matching()
  let clickError: unknown
  try { await sel.submit(page).click() } catch (error) { clickError = error }
  let verified = false
  let verificationError = ''
  const deadline = Date.now() + request.timeoutMs
  for (;;) {
    // Ошибку формы смотрим до чтения: после неё хватает одной проверки.
    const rejected = await transitionSel.error(page).first().isVisible()
    try {
      verified = await matching() > before
      verificationError = ''
    } catch (error) { verificationError = error instanceof CliError ? error.message : firstLine(error) }
    if (verified || rejected || clickError || Date.now() >= deadline) break
    await page.waitForTimeout(POLL_MS)
  }
  if (!verified) {
    const observation = await visibleError(transitionSel.error(page))
    const detail = observation.text || observation.failure || (clickError ? firstLine(clickError) : 'публикация не подтверждена')
    const verification = verificationError ? ` Проверка комментариев: ${verificationError}.` : ''
    throw unknownState(`Комментарий к ${key}: ${detail}.${verification}`, clickError ? 'submit' : 'confirmation')
  }
  return { key, url, result: 'commented' }
}
