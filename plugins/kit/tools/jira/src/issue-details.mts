import type { Page } from 'playwright-core'
import { transitionSel as sel, issueSel } from './selectors.mts'
import { isIssueKey, keyAtStart } from './issue-key.mts'

const DEFAULT_BUG_TYPES = ['Баг', 'Ошибка', 'Дефект', 'Bug']

const normalize = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase()

export const isBugType = (type: string, bugTypes: readonly string[] = DEFAULT_BUG_TYPES): boolean =>
  bugTypes.some(candidate => normalize(candidate) === normalize(type))

export interface IssueDetails {
  issueType?: string
  isBug?: boolean
  reporter?: { name: string; login: string }
  createdAt?: string
  parentKey?: string
}

// Читает с открытой карточки то, что на ней есть: отсутствующее поле просто не попадает в ответ.
export async function readDetails(page: Page, bugTypes?: readonly string[]): Promise<IssueDetails> {
  const details: IssueDetails = {}
  const type = sel.typeValue(page)
  if (await type.count()) {
    details.issueType = (await type.first().innerText()).trim()
    details.isBug = isBugType(details.issueType, bugTypes)
  }
  const reporter = sel.reporterUser(page)
  if (await reporter.count()) {
    const login = await reporter.first().getAttribute('rel')
    if (login) details.reporter = { name: (await reporter.first().innerText()).trim(), login }
  }
  const created = sel.createdTime(page)
  if (await created.count()) details.createdAt = await created.first().getAttribute('datetime') ?? undefined
  const parent = issueSel.parentValue(page)
  if (await parent.count()) {
    const link = await parent.getAttribute('href') ?? await parent.locator('a[href*="/browse/"]').first().getAttribute('href', { timeout: 50 }).catch(() => null)
    const key = link?.match(/\/browse\/([^/?#]+)(?:$|[?#])/i)?.[1] ?? keyAtStart((await parent.innerText()).trim())
    if (key && isIssueKey(key)) details.parentKey = key
  }
  return details
}
