import { readFileSync } from 'node:fs'
import { invalidRanges, parseRoadmap, sameEstimate } from './parse.mts'
import { listRoadmaps } from './roadmaps.mts'
import { readState, writeFileAtomic } from './state.mts'
import { blocked, errorMessage, ok } from './types.mts'
import type { CommandResponse, Estimate, Io, ParsedStep, Problem, Range, StateStep } from './types.mts'

export interface Totals {
  sum: Estimate
  remaining: Estimate
  critical: { chain: string[]; total: Estimate }
}

interface EstimateResult {
  slug: string
  changed: boolean
  critical: Totals['critical']
}
type EstimateOutcome = CommandResponse<{ roadmaps: EstimateResult[] }>

const zero = (): Estimate => ({ manual: { min: 0, max: 0 }, agent: { min: 0, max: 0 } })
const addRange = (a: Range, b: Range): Range => ({ min: a.min + b.min, max: a.max + b.max })
const add = (a: Estimate, b: Estimate): Estimate => ({ manual: addRange(a.manual, b.manual), agent: addRange(a.agent, b.agent) })

export function computeTotals(steps: StateStep[]): Totals {
  let sum = zero()
  let remaining = zero()
  let critical: Totals['critical'] = { chain: [], total: zero() }
  const byId = new Map(steps.map((step, index) => [step.id, { step, index }]))
  const memo = new Map<string, Totals['critical']>()
  const visiting = new Set<string>()

  function longest(step: StateStep): Totals['critical'] {
    const known = memo.get(step.id)
    if (known) return known
    if (visiting.has(step.id)) {
      const path = [...visiting]
      const cycle = path.slice(path.indexOf(step.id)).concat(step.id)
      throw new Error(`Цикл зависимостей: ${cycle.join(' → ')}.`)
    }
    visiting.add(step.id)

    let best: Totals['critical'] | undefined
    let bestIndex = Infinity
    for (const dep of step.dependsOn) {
      if (dep.includes(':')) continue
      const previous = byId.get(dep)
      if (!previous) continue
      const candidate = longest(previous.step)
      const max = candidate.total.manual.max
      const bestMax = best?.total.manual.max ?? 0
      if (max > bestMax || (max === bestMax && previous.index < bestIndex)) {
        best = candidate
        bestIndex = previous.index
      }
    }

    const result = { chain: [...(best?.chain ?? []), step.id], total: add(best?.total ?? zero(), step.estimate ?? zero()) }
    visiting.delete(step.id)
    memo.set(step.id, result)
    return result
  }

  for (const step of steps) {
    if (step.estimate) {
      sum = add(sum, step.estimate)
      if (step.status !== 'closed') remaining = add(remaining, step.estimate)
    }
    const candidate = longest(step)
    if (!critical.chain.length || candidate.total.manual.max > critical.total.manual.max) critical = candidate
  }
  return { sum, remaining, critical }
}

const format = ({ min, max }: Range): string => `${min}–${max}д`
const tag = (estimate: Estimate): string => `(est: ${format(estimate.manual)} / agent: ${format(estimate.agent)})`
const EST_TAG = /\(est:[^()]*\)/

function updateTag(line: string, estimate: Estimate | null | undefined): string {
  if (!estimate) return line.replace(/[ \t]*\(est:[^()]*\)/, '')
  if (EST_TAG.test(line)) return line.replace(EST_TAG, tag(estimate))
  return line.replace(/[ \t]*$/, spaces => ` ${tag(estimate)}${spaces}`)
}

export function renderEstimate(markdown: string, steps: StateStep[]): { text: string; problems: Problem[] } {
  return render(markdown, parseRoadmap(markdown).steps, steps, computeTotals(steps))
}

function render(markdown: string, parsed: ParsedStep[], steps: StateStep[], totals: Totals): { text: string; problems: Problem[] } {
  const rows = [
    { prefix: 'Сумма', estimate: totals.sum },
    { prefix: 'Критический путь', estimate: totals.critical.total },
    { prefix: 'Осталось', estimate: totals.remaining },
  ]
  const byId = new Map(steps.map(step => [step.id, step]))
  const byLine = new Map(parsed.map(step => [step.line, step]))
  const problems: Problem[] = []
  let inSection = false
  const lines = markdown.split(/(\r?\n)/)

  for (let index = 0; index < lines.length; index += 2) {
    const line = index / 2 + 1
    const step = byLine.get(line)
    const saved = step && byId.get(step.id)
    if (step && saved && !sameEstimate(step.estimate, saved.estimate)) {
      lines[index] = updateTag(lines[index], saved.estimate)
      problems.push({ line, step: step.id, message: 'Тег est расходится с оценкой в состоянии.' })
    }

    const heading = /^## (.*)$/.exec(lines[index])
    if (heading) inSection = heading[1].trim() === 'Оценка'
    if (!inSection) continue
    const cells = lines[index].split('|')
    if (cells.length !== 5 || cells[0].trim() || cells[4].trim()) continue
    const label = cells[1].trim()
    const row = rows.find(item => label.startsWith(item.prefix))
    if (!row) continue
    for (const [cell, range] of [[2, 'manual'], [3, 'agent']] as const) {
      const value = format(row.estimate[range])
      if (cells[cell].trim() === value) continue
      const original = cells[cell]
      cells[cell] = original.trim()
        ? original.replace(/\S(?:.*\S)?/, value)
        : ` ${value} `
      problems.push({ line, message: `Строка «${label}»: расходится значение ${range}.` })
    }
    lines[index] = cells.join('|')
  }
  return { text: lines.join(''), problems }
}

export function estimateRangeProblems(steps: StateStep[], parsed: ParsedStep[], slug: string): Problem[] {
  const stateEstimates = new Map(steps.map(step => [step.id, step.estimate]))
  const markdownSteps = new Map(parsed.map(step => [step.id, step]))
  const ids = new Set([...markdownSteps.keys(), ...stateEstimates.keys()])
  return [...ids].flatMap(id => {
    const markdownStep = markdownSteps.get(id)
    const ranges = new Set([...invalidRanges(stateEstimates.get(id)), ...invalidRanges(markdownStep?.estimate)])
    return [...ranges].map(range => ({
      slug, step: id, line: markdownStep?.line, message: `Минимум диапазона ${range} больше максимума.`,
    }))
  })
}

export function estimateRoadmaps(root: string, options: { slug?: string; check?: boolean; io?: Io }): EstimateOutcome {
  const results: EstimateResult[] = []
  const problems: Problem[] = []
  const pending: { file: string; text: string }[] = []
  try {
    for (const { slug, roadmapFile, stateFile } of listRoadmaps(root, options.slug)) {
      const read = readState(stateFile)
      if (read.kind === 'missing') continue
      if (read.kind === 'error') return blocked(undefined, [{ slug, message: read.message }])

      const markdown = readFileSync(roadmapFile, 'utf8')
      const parsed = parseRoadmap(markdown)
      const invalid = estimateRangeProblems(read.state.steps, parsed.steps, slug)
      if (invalid.length) return blocked(undefined, invalid)

      try {
        const totals = computeTotals(read.state.steps)
        const rendered = render(markdown, parsed.steps, read.state.steps, totals)
        const changed = rendered.text !== markdown
        results.push({ slug, changed, critical: totals.critical })
        if (options.check) problems.push(...rendered.problems.map(problem => ({ ...problem, slug })))
        else if (changed) pending.push({ file: roadmapFile, text: rendered.text })
      } catch (error) {
        return blocked(undefined, [{ slug, message: errorMessage(error) }])
      }
    }

    if (problems.length) return blocked(undefined, problems)
    for (const item of pending) writeFileAtomic(item.file, item.text, options.io)
    return ok({ roadmaps: results })
  } catch (error) {
    return blocked(errorMessage(error))
  }
}
