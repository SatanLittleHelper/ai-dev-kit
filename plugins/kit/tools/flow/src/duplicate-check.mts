import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { DocumentStageName } from './stages.mts'
import type { TaskState } from './types.mts'
import { contentLines, findDuplicates } from './validators/duplicates.mts'

const PREVIOUS: Record<DocumentStageName, DocumentStageName[]> = { spec: [], 'test-plan': ['spec'], plan: ['spec', 'test-plan'], diagnosis: [] }

const HINT = 'Оставьте содержание в документе его уровня, замените его ссылкой на согласованный документ или обоснуйте исключение парой строк <!-- duplicate-check:ignore причина --> и <!-- duplicate-check:end -->.'

// Документы предыдущих стадий с подтверждённым путём: завершённые и пропущенные с зарегистрированным согласованным документом.
function previousDocuments(state: TaskState, stage: DocumentStageName): { stage: DocumentStageName; path: string }[] {
  return PREVIOUS[stage].flatMap(name => {
    const found = state.stages.find(candidate => candidate.name === name)
    const approved = found?.status === 'done' || (found?.status === 'skipped' && found.reason?.startsWith('approved:'))

    return approved && found?.evidence ? [{ stage: name, path: found.evidence }] : []
  })
}

export function duplicateProblems(root: string, state: TaskState, stage: DocumentStageName, markdown: string): string[] {
  if (stage === 'diagnosis') return []

  // Ошибки маркеров не прерывают проверку: они идут в общий список вместе с ошибками чтения и совпадениями.
  const current = contentLines(markdown, true)
  const problems: string[] = [...current.problems]
  for (const previous of previousDocuments(state, stage)) {
    let text: string
    try {
      text = readFileSync(resolve(root, previous.path), 'utf8')
    } catch {
      // Отсутствующий файл, каталог и ошибка доступа одинаково недоступны; остальные документы проверяются дальше.
      problems.push(`Документ стадии ${previous.stage} недоступен: ${previous.path}.`)
      continue
    }

    const found = findDuplicates(current.lines, contentLines(text, false).lines)
    for (const item of found) problems.push(`Крупное совпадение: строки ${item.current.from}–${item.current.to} этого документа и строки ${item.previous.from}–${item.previous.to} документа ${previous.stage} (${previous.path}).`)
  }

  return problems.some(problem => problem.startsWith('Крупное совпадение')) ? [...problems, HINT] : problems
}
