import { readFileSync } from 'node:fs'
import { resolveForeign } from './deps.mts'
import { invalidRanges, parseRoadmap, sameEstimate } from './parse.mts'
import { listRoadmaps } from './roadmaps.mts'
import { workingTree } from './source.mts'
import { readState } from './state.mts'
import type { Problem } from './types.mts'

export function validateRoadmaps(root: string, slug?: string): Problem[] {
  const roadmaps = listRoadmaps(root, slug)
  if (slug !== undefined && roadmaps.length === 0) return [{ slug, message: 'Роадмап не найден.' }]

  const source = workingTree(root)
  const problems: Problem[] = []
  for (const roadmap of roadmaps) {
    const { steps, problems: parseProblems } = parseRoadmap(readFileSync(roadmap.roadmapFile, 'utf8'))
    const report = (problem: Problem) => problems.push({ ...problem, slug: roadmap.slug })
    parseProblems.forEach(report)

    const result = readState(roadmap.stateFile)
    if (result.kind === 'error') report({ message: result.message })
    const stateSteps = result.kind === 'ok' ? new Map(result.state.steps.map(step => [step.id, step])) : undefined
    const linesById = new Map<string, number[]>()
    for (const step of steps) {
      const lines = linesById.get(step.id) ?? []
      lines.push(step.line)
      linesById.set(step.id, lines)
    }
    for (const [step, lines] of linesById) {
      if (lines.length > 1) report({ step, line: lines[0], message: `Повтор идентификатора на строках ${lines.join(', ')}.` })
    }
    for (const id of stateSteps?.keys() ?? []) {
      if (!linesById.has(id)) report({ step: id, message: 'Шаг из состояния отсутствует в роадмапе.' })
    }

    for (const step of steps) {
      const issue = (message: string) => report({ step: step.id, line: step.line, message })
      const saved = stateSteps?.get(step.id)
      const estimate = step.estimate ?? saved?.estimate
      for (const range of invalidRanges(estimate)) issue(`Минимум диапазона ${range} больше максимума.`)
      if (estimate && estimate.agent.max > 7) issue(`Максимум диапазона agent (${estimate.agent.max}д) превышает 7 дней.`)

      if (stateSteps && !saved) issue('Шаг отсутствует в состоянии.')
      if (saved) {
        if (step.checked !== (saved.status === 'closed')) issue('Чекбокс расходится со статусом closed.')
        if (saved.status === 'closed' && saved.blockedBy?.length) issue('Закрытый шаг не может ждать (blockedBy).')
        if (!sameEstimate(step.estimate, saved.estimate)) issue('Тег est расходится с оценкой в состоянии.')
        if (step.dependsOn.length !== saved.dependsOn.length
          || step.dependsOn.some((dep, i) => dep !== saved.dependsOn[i])) issue('Тег depends расходится с зависимостями в состоянии.')
      }

      for (const dep of step.dependsOn) {
        const [other, id] = dep.split(':')
        const status = id === undefined ? (linesById.has(dep) ? 'open' : 'broken') : resolveForeign(source, other, id)
        if (status === 'broken') issue(`Ссылка битая: ${dep}.`)
        if (status === 'unreadable') issue(`Не удалось прочитать состояние роадмапа для зависимости ${dep}.`)
      }
    }
  }
  return problems
}
