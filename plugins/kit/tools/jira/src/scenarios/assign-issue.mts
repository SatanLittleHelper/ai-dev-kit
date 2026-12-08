import type { Page } from 'playwright-core'
import { visibleError } from '../browser.mts'
import { choose } from '../choose.mts'
import { CliError, EXIT, firstLine, step } from '../errors.mts'
import { transitionSel as sel } from '../selectors.mts'

// В строке подсказки («ФИО - email (логин)») email стоит отдельным токеном; сравниваем его целиком, а не по вхождению.
const emailIn = (label: string): string | undefined => label.match(/[^\s()]+@[^\s()]+/)?.[0].toLowerCase()

// Назначает исполнителя через диалог Assign на карточке. Повторное назначение того же пользователя ничего не меняет.
export async function assignIssue(page: Page, user: string): Promise<void> {
  await step('open', 'Открытие', 'диалога назначения', async () => { await sel.assignLink(page).click(); await sel.assignDialog(page).waitFor() })
  // Jira ищет по логину (часть email до «@»), а в строке подсказки показывает полный email — по нему и сверяем точно.
  // Автора тикета задают логином: он стоит в подсказке в скобках.
  const byEmail = user.includes('@')
  const login = user.split('@')[0]
  const accept = (label: string): boolean => byEmail ? emailIn(label) === user.toLowerCase() : label.toLowerCase().includes(`(${user.toLowerCase()})`)
  await step('selection', 'Выбор', 'исполнителя', () => choose(page, sel.assignField(page), login, accept, 'Исполнитель'))
  const selected = (await sel.assignField(page).inputValue()).trim()
  let clickError: unknown
  let closed = false
  try {
    await sel.assignSubmit(page).click()
    await sel.assignDialog(page).waitFor({ state: 'hidden' })
    closed = true
  } catch (error) { clickError = error }
  const observation = await visibleError(sel.error(page))
  // Штатное закрытие диалога без ошибки Jira остаётся подтверждением назначения.
  if (closed && !observation.text && !observation.failure) return
  let confirmed = false
  let verificationError = ''
  try {
    const response = await page.goto(page.url())
    const actual = (await sel.assigneeValue(page).innerText()).trim().toLowerCase()
    confirmed = Boolean(response?.ok()) && [login, selected].some(value => value && value.toLowerCase() === actual)
  } catch (error) { verificationError = firstLine(error) }
  if (!confirmed) {
    const detail = observation.text || observation.failure || (clickError ? firstLine(clickError) : 'назначение не подтверждено')
    const verification = verificationError ? ` Проверка карточки: ${verificationError}.` : ''
    throw new CliError(`Не удалось назначить исполнителя ${user}: ${detail}.${verification}`, EXIT.UNKNOWN, 'confirmation')
  }
}
