import type { Estimate, ParsedStep, Problem, Range } from './types.mts'

const SECTIONS = ['Задачи', 'Список задач', 'Шаги']
const STEP = /^- \[( |x)\] (\S+)(?:\s+(?:[—-]\s*)?(.*))?$/
const TAG = /\((Jira|est|depends|touches):\s*([^()]*)\)/g
const RANGE = '(\\d+(?:[.,]\\d+)?)[–-](\\d+(?:[.,]\\d+)?)д'
const EST = new RegExp(`^${RANGE}\\s*/\\s*agent:\\s*${RANGE}$`)
const DEP = /^[\w.-]+(?::[\w.-]+)?$/

const num = (value: string): number => Number(value.replace(',', '.'))
const pair = (min: string, max: string): Range => ({ min: num(min), max: num(max) })

export function sameEstimate(first: Estimate | null | undefined, second: Estimate | null | undefined): boolean {
  if (!first || !second) return !first && !second
  return first.manual.min === second.manual.min && first.manual.max === second.manual.max
    && first.agent.min === second.agent.min && first.agent.max === second.agent.max
}

export function invalidRanges(estimate: Estimate | null | undefined): string[] {
  return estimate
    ? (['manual', 'agent'] as const).filter(range => estimate[range].min > estimate[range].max)
    : []
}

export function parseRoadmap(markdown: string): { steps: ParsedStep[]; problems: Problem[] } {
  const steps: ParsedStep[] = []
  const problems: Problem[] = []
  let inSection = false
  markdown.split(/\r?\n/).forEach((raw, index) => {
    const heading = /^## (.*)$/.exec(raw)
    if (heading) inSection = SECTIONS.includes(heading[1].trim())
    const match = inSection ? STEP.exec(raw) : null
    if (!match) return

    const [, mark, id, rest = ''] = match
    const line = index + 1
    const title = rest.replace(TAG, '').trim()
    const step: ParsedStep = { id, title, checked: mark === 'x', line, dependsOn: [], touches: [] }
    const report = (message: string) => problems.push({ line, step: id, message })

    for (const [, tag] of title.matchAll(/\((Jira|est|depends|touches):/g)) {
      report(`Тег ${tag} не закрыт скобкой.`)
    }
    for (const [, tag, value] of rest.matchAll(TAG)) {
      if (tag === 'Jira') {
        step.ticket ??= value.trim()
      } else if (tag === 'est') {
        const parsed = EST.exec(value.trim())
        if (parsed) step.estimate ??= { manual: pair(parsed[1], parsed[2]), agent: pair(parsed[3], parsed[4]) }
        else report(`Тег est не разобран: «${value.trim()}». Ожидается «1–2д / agent: 0.5–1д».`)
      } else if (tag === 'touches') {
        const items = value.split(',').map(item => item.trim()).filter(Boolean)
        if (!items.length) report('Тег touches пуст.')
        else if (!step.touches.length) step.touches = items
      } else {
        const items = value.split(',').map(item => item.trim())
        if (items.some(item => !DEP.test(item))) report(`Тег depends не разобран: «${value.trim()}».`)
        else if (!step.dependsOn.length) step.dependsOn = items
      }
    }
    steps.push(step)
  })

  return { steps, problems }
}
