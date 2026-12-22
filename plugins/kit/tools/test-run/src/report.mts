import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { blocked, failed, ok, readJson, type Response } from './common.mts'

const LABELS: Record<string, string> = { passed: 'пройден', notes: 'пройден с замечаниями', failed: 'провален', skipped: 'пропущен' }

interface TestResult { id: string; status: string; reason?: string }

export function summary(cwd: string, plan?: string, results?: string): Response {
  if (!plan || !results || !existsSync(resolve(cwd, plan)) || !existsSync(resolve(cwd, results))) {
    return blocked('Укажите существующие файлы: --plan <тест-план> --results <файл.json>.')
  }
  const tests = [...readFileSync(resolve(cwd, plan), 'utf8').matchAll(/^### (T\d+)\.\s*(.+)$/gm)].map(([, id, title]) => ({ id, title: title.trim() }))
  const list: unknown = readJson(resolve(cwd, results))
  if (!tests.length) return blocked('В тест-плане нет заголовков вида «### T1. …».')
  if (!Array.isArray(list)) return blocked('Файл результатов — список объектов { id, status, reason? }.')

  const testIds = new Set(tests.map(test => test.id))
  const byId = new Map<string, TestResult>()
  const problems: string[] = []
  if (testIds.size !== tests.length) {
    const seen = new Set<string>()
    for (const { id } of tests) {
      if (seen.has(id)) problems.push(`Тест ${id} указан в плане дважды.`)
      seen.add(id)
    }
  }
  for (const item of list as TestResult[]) {
    if (!testIds.has(item?.id)) problems.push(`Нет теста ${item?.id} в плане.`)
    else if (byId.has(item.id)) problems.push(`Результат ${item.id} задан дважды.`)
    else {
      byId.set(item.id, item)
      if (typeof item.status !== 'string' || !Object.hasOwn(LABELS, item.status)) problems.push(`${item.id}: допустимые статусы — ${Object.keys(LABELS).join(', ')}.`)
      if (item.status === 'skipped' && (typeof item.reason !== 'string' || !item.reason.trim())) problems.push(`${item.id}: для пропуска нужна reason.`)
    }
  }
  for (const test of tests) if (!byId.has(test.id)) problems.push(`Нет результата для ${test.id}.`)
  if (problems.length) return failed('Сводка не построена.', { problems })

  const ids = (status: string): string[] => tests.filter(test => byId.get(test.id)!.status === status).map(test => test.id)
  const [passed, notes, broken, skipped] = ['passed', 'notes', 'failed', 'skipped'].map(ids)
  const verdict = broken.length ? 'ЕСТЬ ОШИБКИ' : skipped.length ? 'ЕСТЬ ПРОПУСКИ' : 'ПРОЙДЕНО'
  const markdown = [
    `**Вердикт:** ${verdict}`,
    '',
    '## Сводка',
    '',
    '| Всего | Пройдено | Пройдено с замечаниями | Провалено | Пропущено |',
    '|---|---|---|---|---|',
    `| ${tests.length} | ${passed.length} | ${notes.length} | ${broken.length} | ${skipped.length} |`,
    '',
    '## Результаты',
    '',
    '| ID | Тест | Статус |',
    '|---|---|---|',
    ...[...broken, ...notes, ...skipped, ...passed].map(id => tests.find(test => test.id === id)!).map(test => `| ${test.id} | ${test.title.replaceAll('|', '\\|')} | ${LABELS[byId.get(test.id)!.status]} |`),
    '',
    '## Пропущенные тесты',
    '',
    ...(skipped.length ? skipped.map(id => `- ${id}: ${byId.get(id)!.reason}`) : ['нет']),
  ].join('\n')

  const showReport = broken.length + notes.length + skipped.length > 0

  return ok({ verdict, showReport, markdown, detailsOrder: [...broken, ...notes], failed: broken })
}

export function browserCheck(args = ''): Response {
  const parts = (args.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [])
    .map(part => part.replace(/"([^"]*)"|'([^']*)'/g, (_, double, single) => double ?? single))
  const flag = parts.findIndex(part => part === '--user-data-dir' || part.startsWith('--user-data-dir='))
  const inline = parts[flag]?.startsWith('--user-data-dir=') ? parts[flag].slice('--user-data-dir='.length) : undefined
  const profileDir = flag < 0 ? undefined : inline ?? (parts[flag + 1]?.startsWith('--') ? undefined : parts[flag + 1])
  const problems = [
    ...(profileDir ? [] : ['нет --user-data-dir <путь>']),
    ...(parts.includes('--headless') ? [] : ['нет --headless']),
    ...(parts.includes('--isolated') ? ['убрать --isolated'] : []),
  ]
  return problems.length ? blocked(`Конфигурация браузера не подходит: ${problems.join(', ')}.`, { problems }) : ok({ profileDir })
}
