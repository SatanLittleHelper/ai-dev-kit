export const EXIT = { FAILURE: 1, LOGIN: 2, NOT_FOUND: 3, LOCKED: 4, UNKNOWN: 5 } as const

export function technicalCode(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && /^(?:E[A-Z0-9_]+|ERR_[A-Z0-9_]+)$/.test(code) ? code : undefined
}

export function explainBrowserError(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  const lines = message.split('\n')
  const header = lines[0] ?? ''
  const code = header.match(/^(?:(?:page|frame)\.goto: )?net::(ERR_[A-Z0-9_]+)\b/i)?.[1] ?? technicalCode(error)
  if (code) return `сетевая или системная ошибка (${code})`
  if (/strict mode violation:/i.test(header)) return 'найдено несколько подходящих элементов'
  if (/^(?:.*?: )?(?:Target page, context or browser has been closed|(?:Page|Browser|Context) (?:has been )?closed)/i.test(header)) return 'страница или браузер закрыты'
  // Только строки наблюдений Playwright: содержимое locator(...) может включать пользовательский ввод.
  const observations = lines.filter(line => /^\s*(?:-\s*)?(?:element is not enabled|element is not visible|element is hidden|<[^>]*> intercepts pointer events)/i.test(line))
  const timeout = header.match(/(?:^|: )Timeout (\d+)ms exceeded/i)?.[1]
  const suffix = timeout ? ` (${timeout} мс)` : ''
  if (observations.some(line => /intercepts pointer events/i.test(line))) return `элемент перекрыт, истекло ожидание${suffix}`
  if (observations.some(line => /element is not enabled/i.test(line))) return `элемент оставался недоступным, истекло ожидание${suffix}`
  if (observations.some(line => /element is (?:not visible|hidden)/i.test(line))) return `элемент оставался невидимым, истекло ожидание${suffix}`
  if (timeout || /^(?:.*?: )?(?:timeout|timed out)/i.test(header) || (error instanceof Error && error.name === 'TimeoutError')) return `истекло время ожидания${suffix}`
  return 'неизвестная техническая ошибка'
}

// Никогда не передаём сырой журнал Playwright пользователю.
export const firstLine = explainBrowserError

export class CliError extends Error {
  code: number
  stage?: string
  constructor(message: string, code: number, stage?: string) {
    super(message)
    this.code = code
    this.stage = stage
    this.name = 'CliError'
  }
}

export async function step<T>(stage: string, action: string, target: string, run: () => Promise<T>): Promise<T> {
  try { return await run() } catch (error) {
    if (error instanceof CliError) throw new CliError(error.message, error.code, error.stage ?? stage)
    throw new CliError(`${action} ${target}: ${explainBrowserError(error)}.`, EXIT.FAILURE, stage)
  }
}

export const unknownState = (reason: string, stage?: string): CliError => new CliError(`${reason} Состояние неизвестно, проверьте Jira.`, EXIT.UNKNOWN, stage)
