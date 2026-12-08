import { formatErrors, lintMarkup } from '../../../jira/src/draft/lint.mts'
import { DECISIONS, decisionOf, needsCode, section } from '../decision.mts'
import { checkRussian } from './language.mts'
import { placeholderProblems } from './markdown.mts'

const SECTIONS = ['Симптом', 'Причина', 'Воспроизведение', 'Не проверено', 'Регрессионный тест']

export function checkDiagnosis(markdown: string): string[] {
  const problems = checkRussian(markdown)
  for (const title of SECTIONS) {
    if (!section(markdown, title)) problems.push(`Нет раздела «## ${title}» или он пуст.`)
  }

  const decision = decisionOf(markdown)
  if (!decision) problems.push(`В разделе «## Решение» должно быть ровно одно из: ${DECISIONS.join(', ')}.`)
  else if (!needsCode(decision) && !section(markdown, 'Комментарий в Jira')) problems.push(`Для решения ${decision} нужен раздел «## Комментарий в Jira».`)

  const comment = section(markdown, 'Комментарий в Jira')
  const markup = comment ? lintMarkup(comment) : []
  if (markup.length) problems.push(`Комментарий в Jira не пройдёт проверку разметки: ${formatErrors(markup)}`)

  return [...problems, ...placeholderProblems(markdown)]
}
