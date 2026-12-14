import { KIT_CLI } from './install/confirm.mts'
import { type Agent } from './types.mts'
import {
  MARKETPLACE, STACK_PLUGINS, claudePlugins, codexPlugins, marketplaceNames, selectPlugins,
} from './update-config.mts'
import type { Runner, Step } from './update.mts'

export type ComponentRow = { id: string; channel: Agent; status: 'updated' | 'skipped' | 'failed'; reason?: string }
export type Ran = { argv: string[]; code: number }

// Строка «обновлено» опирается на фактический результат команды, а не на изменившиеся файлы конфигурации.
export function componentRows(root: string, agents: Agent[], runner: Runner, steps: Step[], ran: Ran[]): ComponentRow[] {
  const step = (id: string) => steps.find(item => item.id === id)
  const rows: ComponentRow[] = []
  for (const channel of ['claude', 'codex'] as const) {
    if (!agents.includes(channel)) continue
    const names = channel === 'claude' ? marketplaceNames(root) : ['kit', ...Object.keys(STACK_PLUGINS)]
    let states: Record<string, unknown>
    try {
      states = channel === 'claude' ? claudePlugins(root) : codexPlugins(root)
    } catch (error) {
      rows.push({ id: 'config', channel, status: 'failed', reason: (error as Error).message })
      continue
    }
    const selected = selectPlugins(root, names, states)
    for (const id of names) {
      const add = (status: ComponentRow['status'], reason?: string) => rows.push({ id, channel, status, ...(reason ? { reason } : {}) })
      if (states[`${id}@${MARKETPLACE}`] === false) add('skipped', 'отключён в проекте')
      else if (!selected.includes(id)) continue // плагин чужого стека
      else if (!runner.has(channel)) add('skipped', `CLI ${channel} не найден: плагин не обновлялся`)
      else if (channel === 'claude') {
        const own = ran.find(item => item.argv.join(' ') === `claude plugin update ${id}@${MARKETPLACE}`)
        if (own?.code === 0) add('updated')
        else add('failed', own ? `${own.argv.join(' ')}: код ${own.code}` : step('claude-plugins')?.reason)
      } else if (step('codex-plugins')?.status === 'ok') add('updated')
      else add('failed', step('codex-plugins')?.reason)
    }
  }
  const opencode = step('opencode')
  if (agents.includes('opencode') && opencode) {
    rows.push(opencode.status === 'failed'
      ? { id: 'opencode.jsonc', channel: 'opencode', status: 'failed', reason: opencode.reason }
      : { id: 'opencode.jsonc', channel: 'opencode', status: 'updated' })
  }
  return rows
}

export function remainingActions(agents: Agent[], runner: Runner, steps: Step[], rows: ComponentRow[]): string[] {
  const failed = steps.filter(step => step.status === 'failed')
  const missing = agents.filter(agent => agent !== 'opencode' && !runner.has(agent))
  const actions = [
    ...missing.map(agent => `установите CLI ${agent}: его плагины не обновлялись`),
    ...failed.map(step => `${step.id}: ${step.reason ?? 'не выполнен'}`),
  ]
  if (failed.length || missing.length || rows.some(row => row.status === 'failed')) {
    actions.push(`после исправления повторите: ${KIT_CLI} update --agents ${agents.join(',')}`)
  }
  return actions
}
