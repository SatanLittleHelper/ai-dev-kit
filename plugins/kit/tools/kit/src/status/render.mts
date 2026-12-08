import type { StatusReport } from './status.mts'

// Нейтральный описательный инвентарь: без секций fix и без фильтрации до проблем.
export function renderStatusText(report: StatusReport): string {
  const lines = [`результат: ${report.result}`]
  if (report.reason) lines.push(report.reason)
  if (report.result === 'ok') {
    lines.push(`кит: ${report.version.kit || 'нет git-данных'} (подмодуль закреплён: ${report.version.pinned || '—'})`)
    lines.push(`агенты: ${report.agents.join(', ')}`)
    lines.push('компоненты:')
    for (const component of report.components) lines.push(`[${component.state}] ${component.id}: ${component.message}`)
    const counts = new Map<string, number>()
    for (const component of report.components) counts.set(component.state, (counts.get(component.state) ?? 0) + 1)
    lines.push(`итого: ${[...counts].map(([state, count]) => `${state} ${count}`).join(', ')}`)
  }
  return `${lines.join('\n')}\n`
}
