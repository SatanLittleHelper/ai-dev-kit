import type { Agent } from '../types.mts'
import type { InstallReport } from './install.mts'

// По образцу renderUpdateText/renderDoctorText: сводка шагов и created/changed/unchanged по файлам.
export function renderInstallText(report: InstallReport): string {
  const lines = [`результат: ${report.result}`]
  if (report.reason) lines.push(report.reason)
  if (report.question) {
    lines.push(report.question, ...(report.agents as readonly { id: Agent; selected: boolean }[]).map(agent => `[x] ${agent.id}`))
  }
  for (const step of report.steps) {
    lines.push(`${step.id}: ${step.status}${step.reason ? ` (${step.reason})` : ''}`)
  }
  if (report.files) {
    const { created, changed, unchanged } = report.files
    lines.push(`файлы: создано ${created.length}, изменено ${changed.length}, без изменений ${unchanged.length}`)
    if (created.length) lines.push('создано:', ...created.map(path => `  ${path}`))
    if (changed.length) lines.push('изменено:', ...changed.map(path => `  ${path}`))
    if (unchanged.length) lines.push('без изменений:', ...unchanged.map(path => `  ${path}`))
  }
  if (report.restartRequired) lines.push('перезапустите агента, чтобы загрузить плагины')
  return `${lines.join('\n')}\n`
}
