import type { TaskState } from '../types.mts'
import { parallelOf } from './branches.mts'

// Требования — элементы нумерованного списка раздела «Требования» спеки. Не нашли — явная ошибка, а не молчаливый пропуск.
const requirementCount = (spec: string): number => {
  const section = /^## Требования\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(spec)?.[1]
  return section === undefined ? 0 : (section.match(/^\d+\. /gm) ?? []).length
}

const bodyOf = (document: string, number: number): string | null => {
  const start = document.search(new RegExp(`^## R${number} · `, 'm'))
  if (start === -1) return null
  const rest = document.slice(start + 1)
  const end = rest.search(/^## /m)
  return end === -1 ? rest : rest.slice(0, end)
}

export function coverageProblems(spec: string, testPlan: string): string[] {
  const total = requirementCount(spec)
  if (total === 0) return ['Из спеки не удалось извлечь требования: нужен раздел «## Требования» с нумерованным списком.']
  const problems: string[] = []
  for (let number = 1; number <= total; number++) {
    const body = bodyOf(testPlan, number)
    if (body === null) problems.push(`Для требования R${number} нет раздела тест-плана.`)
    else if (!/^\*\*[UIE]\d+ · /m.test(body) && !/^Не покрываем: \S/m.test(body)) problems.push(`Требование R${number} не покрыто: нужны кейсы или строка «Не покрываем: <причина>».`)
  }
  return problems
}

export function infrastructureProblem(layers: string[], available: Record<string, boolean>): string | null {
  const missing = layers.filter(layer => !available[layer])
  return missing.length ? `Нет инфраструктуры для уровней: ${missing.join(', ')}. Уровень не заменяется более слабым.` : null
}

const contracts = (text: string): Map<string, string> => new Map([...text.matchAll(/^Контракт: (.+?) = (.+)$/gm)].map(match => [match[1].trim(), match[2].trim()]))

// Каждый план связывает своё с каждым требованием отдельно: план реализации — строкой «**Требования:** R1, R2» или «**Не относится:** R3», тест-план — разделами R<N>.
// Машинно проверяемое противоречие — общий контракт («Контракт: имя = значение») с разными значениями; содержательные расхождения в тексте ловит ревью документа.
export function crossCheck(spec: string, plan: string, testPlan: string): string[] {
  const total = requirementCount(spec)
  const problems: string[] = total === 0 ? ['Из спеки не удалось извлечь требования.'] : []
  const referenced = new Set([...plan.matchAll(/^\*\*(?:Требования|Не относится):\*\*\s*(.+)$/gm)].flatMap(line => [...line[1].matchAll(/R(\d+)/g)].map(match => Number(match[1]))))
  const inTests = new Set([...testPlan.matchAll(/^## R(\d+) · /gm)].map(match => Number(match[1])))
  for (let number = 1; number <= total; number++) {
    if (!referenced.has(number)) problems.push(`Покрытие: план реализации не связан с требованием R${number}: нужна строка «**Требования:** R${number}» или «**Не относится:** R${number}».`)
    if (!inTests.has(number)) problems.push(`Тест-план не содержит раздела требования R${number}.`)
  }
  const left = contracts(plan)
  for (const [name, value] of contracts(testPlan)) if (left.has(name) && left.get(name) !== value) problems.push(`Противоречие планов по контракту «${name}»: ${left.get(name)} и ${value}.`)
  return problems
}

// Обоснование должно стоять в разделе «## Неприменимо» согласованного тест-плана; без согласованного тест-плана (хеша) отказ.
export function closeNotApplicable(state: TaskState, input: { reason: string; testPlanHash?: string; testPlanText: string }): { ok: boolean; reason?: string } {
  const reason = input.reason.trim()
  if (!reason) return { ok: false, reason: 'Нужно обоснование неприменимости интеграционных и e2e-проверок.' }
  const section = /^## Неприменимо\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(input.testPlanText)?.[1]
  if (!input.testPlanHash || !section?.includes(reason)) return { ok: false, reason: 'Обоснование не записано в разделе «## Неприменимо» согласованного тест-плана.' }
  parallelOf(state).testNotApplicable = { reason, testPlanHash: input.testPlanHash }
  return { ok: true }
}
