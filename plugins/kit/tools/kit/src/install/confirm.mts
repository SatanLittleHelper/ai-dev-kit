import { realpathSync } from 'node:fs'
import { confirmedChecks } from '../doctor/installed.mts'
import { writtenChecks, type Context } from '../doctor/written.mts'
import type { Agent, RegistryEntry } from '../types.mts'
import type { Runner } from '../update.mts'

export type InstallComponent = {
  id: string
  channel: Agent
  confirmed: 'ok' | 'failed' | 'unchecked'
  reason?: string
  fix?: string
}

export const KIT_CLI = 'node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts'

const CONFIRMED = { ok: 'ok', error: 'failed', warning: 'unchecked', unchecked: 'unchecked' } as const

// Те же проверки, что у doctor: второго источника ожиданий отчёт не заводит.
// opencode плагинов не устанавливает — его подтверждают файлы, на которые ссылается конфиг.
export function confirmInstall(root: string, agents: Agent[], entries: RegistryEntry[], runner: Runner): InstallComponent[] {
  const context: Context = { root: realpathSync(root), entries, runner }
  const written = writtenChecks(agents, context)
  return agents.flatMap(agent => {
    const checks = confirmedChecks(agent, context, written)
    if (agent === 'opencode') {
      const broken = checks.find(check => check.id.includes(':confirmed:file:') && check.status === 'error')
      return [broken
        ? { id: 'opencode.jsonc', channel: agent, confirmed: 'failed' as const, reason: broken.message, fix: broken.fix ?? undefined }
        : { id: 'opencode.jsonc', channel: agent, confirmed: 'ok' as const }]
    }
    return checks.filter(check => check.id.startsWith(`${agent}:confirmed:installed:`)).map(check => ({
      id: check.id.slice(`${agent}:confirmed:installed:`.length),
      channel: agent,
      confirmed: CONFIRMED[check.status],
      ...(check.status === 'ok' ? {} : { reason: check.message }),
      ...(check.fix ? { fix: check.fix } : {}),
    }))
  })
}
