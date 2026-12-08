import type { Agent } from '../types.mts'

export type Status = 'ok' | 'warning' | 'error' | 'unchecked'
export type Layer = 'written' | 'confirmed'
export type DoctorCheck = { id: string; agent: Agent | null; layer: Layer; status: Status; message: string; fix: string | null; kind?: 'disabled' | 'unreadable' }
export type DoctorReport = {
  result: 'ok' | 'failed' | 'blocked'
  reason?: string
  fix?: string
  agents: Agent[]
  agentsFrom?: 'argument' | 'config' | 'files'
  checks: DoctorCheck[]
  summary: Record<Status, number>
}

export function check(
  agent: Agent | null, layer: Layer, item: string, status: Status, message: string, fix: string | null = null,
): DoctorCheck {
  return { id: `${agent ?? 'kit'}:${layer}:${item}`, agent, layer, status, message, fix }
}

export function summarize(checks: readonly DoctorCheck[]): Record<Status, number> {
  const summary: Record<Status, number> = { ok: 0, warning: 0, error: 0, unchecked: 0 }
  for (const { status } of checks) summary[status]++
  return summary
}

export function renderDoctorText(report: DoctorReport): string {
  const lines = [`результат: ${report.result}`]
  if (report.reason) lines.push(report.reason)
  if (report.fix) lines.push(`исправить: ${report.fix}`)
  if (report.agentsFrom) {
    const from = { argument: 'из --agents', config: 'из kit.agents', files: 'определены по файлам проекта' }
    lines.push(`агенты: ${report.agents.join(', ')} (${from[report.agentsFrom]})`)
  }
  const order: Status[] = ['error', 'warning', 'unchecked', 'ok']
  for (const status of order) {
    for (const c of report.checks.filter(item => item.status === status)) lines.push(`[${status}] ${c.id}: ${c.message}`)
  }
  const fixes = new Map<string, string[]>()
  for (const c of report.checks) {
    if (c.fix) fixes.set(c.fix, [...(fixes.get(c.fix) ?? []), c.id])
  }
  if (fixes.size) lines.push('как исправить:')
  for (const [fix, ids] of fixes) lines.push(`  ${fix}`, ...ids.map(id => `    - ${id}`))
  lines.push(`итого: ${order.map(status => `${status} ${report.summary[status]}`).join(', ')}`)
  return `${lines.join('\n')}\n`
}
