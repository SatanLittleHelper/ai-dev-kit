import type { Locator, Page } from 'playwright-core'
import { CliError, EXIT } from './errors.mts'
import { sel } from './selectors.mts'

export const notFound = (field: string, value: string): CliError => new CliError(`Поле «${field}»: значение «${value}» не найдено.`, EXIT.NOT_FOUND)

// Ошибка недоступного значения с точным списком доступных вариантов (пакетный preflight подсказывает типы).
export const notFoundWithOptions = (field: string, value: string, available: readonly string[]): CliError =>
  new CliError(`Поле «${field}»: значение «${value}» недоступно. Доступные варианты: ${available.join(', ')}.`, EXIT.NOT_FOUND)

// Точные варианты поля: native <select> читает options; combobox — подсказки после ввода.
export async function fieldOptions(page: Page, field: Locator): Promise<string[]> {
  if (await field.evaluate(node => node.tagName) === 'SELECT') {
    return (await field.locator('option').allInnerTexts()).map(label => label.trim()).filter(Boolean)
  }
  await field.click()
  await field.fill('')
  await field.press('ArrowDown')
  await sel.listboxReady(page).waitFor({ state: 'attached' }).catch(() => undefined)
  return [...new Set((await sel.options(page).allInnerTexts()).map(s => s.trim()).filter(Boolean))]
}

export async function choose(page: Page, field: Locator, value: string, accept: (label: string) => boolean, fieldName: string): Promise<void> {
  await field.fill(value)
  // У Jira Server при пустой выдаче варианты не появляются: таймаут ожидания значит «ничего не найдено», а не сбой.
  await sel.listboxReady(page).waitFor({ state: 'attached' }).catch(() => undefined)
  const labels = (await sel.options(page).allInnerTexts()).map(label => label.trim())
  const index = labels.findIndex(accept)
  if (index < 0) throw notFound(fieldName, value)
  await sel.options(page).nth(index).click()
}
