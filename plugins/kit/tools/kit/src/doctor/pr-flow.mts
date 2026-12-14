import { checkDelivery, type Instance } from '../delivery.mts'
import { KIT_CLI } from '../install/confirm.mts'
import { script } from './fix.mts'
import { check, type DoctorCheck } from './report.mts'

export type HookState = 'approved' | 'unknown'
type Events = Partial<Record<'UserPromptSubmit' | 'PreToolUse', HookState>>
const EVENTS = ['UserPromptSubmit', 'PreToolUse'] as const

// «одобрен» только для хука, состояние которого подтверждено; без источника — «не проверено».
export function trustChecks(states: Events): DoctorCheck[] {
  return EVENTS.map(event => states[event] === 'approved'
    ? check('codex', 'confirmed', `pr-flow-hook:${event}`, 'ok', `хук ${event} одобрен`)
    : check('codex', 'confirmed', `pr-flow-hook:${event}`, 'unchecked', `доверие к хукам не проверено, проверьте хуки через /hooks (${event})`))
}

export type PrFlowInput = { kit: 'enabled' | 'disabled' | 'absent'; instance: Instance; leftover: boolean }

export function prFlowChecks(agent: 'claude' | 'codex', input: PrFlowInput): DoctorCheck[] {
  const item = 'pr-flow-delivery'
  if (input.kit !== 'enabled') return []                                  // выключенный kit объясняет written-слой
  const install = agent === 'claude' ? script('mods/install-mods.sh', 'kit') : script('mods/install-codex-plugins.sh', 'kit')
  const delivery = checkDelivery(agent, input.instance)
  if (delivery.state === 'absent') return [check(agent, 'confirmed', item, 'error', 'kit не установлен: PR-flow недоступен', install)]
  if (delivery.state === 'unknown') {
    const rows = [check(agent, 'confirmed', item, 'unchecked', `не удалось определить экземпляр kit для проекта: ${delivery.missing.join(', ')}`)]
    if (agent === 'codex') rows.push(...trustChecks({}))
    return rows
  }
  if (delivery.state === 'incomplete') {
    return [check(agent, 'confirmed', item, 'error',
      `установленный kit не содержит PR-flow или поставка неполна: недостаёт ${delivery.missing.join(', ')}. После установки перезапустите сессию`, install)]
  }
  const rows = input.leftover
    ? [check(agent, 'confirmed', item, 'warning', 'остался старый ключ pr-flow@ai-dev-kit вместе с хуками kit: ключ больше не нужен', `${KIT_CLI} update`)]
    : [check(agent, 'confirmed', item, 'unchecked', 'новая копия kit установлена, загрузка в сессии не подтверждена: проверьте в новой сессии')]
  if (agent === 'codex') rows.push(...trustChecks({}))
  return rows
}
