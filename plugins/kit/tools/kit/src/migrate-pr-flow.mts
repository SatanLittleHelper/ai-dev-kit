import { homedir } from 'node:os'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { checkDelivery, claudeInstance, codexInstance, type Delivery, type Instance } from './delivery.mts'
import { claudePlugins, codexPlugins, parseCodexConfig, readText } from './update-config.mts'
import type { Agent } from './types.mts'
import { isObject } from './types.mts'
import type { Runner, Step } from './update.mts'

export type Trust = 'unknown' | { unapproved: string[] }
export type KeyPlan = { removeLegacy: boolean; warnings: string[]; notes: string[]; failed: boolean }

export const LEGACY = 'pr-flow@ai-dev-kit'
const KIT = 'kit@ai-dev-kit'
const TIMEOUT = 10_000

export function planKeys(states: Record<string, unknown>, delivery: Delivery, trust: Trust | null, before?: Record<string, unknown>): KeyPlan {
  const plan: KeyPlan = { removeLegacy: false, warnings: [], notes: [], failed: false }
  if (!Object.hasOwn(states, LEGACY)) return plan
  if (states[KIT] === false) {
    plan.notes.push('новый kit выключен, старый ключ сохранён: новые защиты PR-flow работают только при включённом kit, а работа прежних зависит от доступной старой копии в кеше и состояния агента')
    return plan
  }
  if (states[KIT] !== true) {
    plan.warnings.push('kit не включён после установки плагинов: старый ключ сохранён; включите kit и повторите обновление')
    plan.failed = true
    return plan
  }
  if (!delivery.complete) {
    plan.warnings.push(`поставка kit неполна: ${delivery.missing.join(', ')}; ключ ${LEGACY} сохранён; установите или обновите плагин и перезапустите сессию, затем повторите обновление`)
    plan.failed = true
    return plan
  }
  plan.removeLegacy = true
  if (states[LEGACY] === false) plan.notes.push('отдельного выключателя PR-flow больше нет: прежнее отключение pr-flow сброшено')
  if (before && !Object.hasOwn(before, KIT)) {
    const current = trust === null ? 'теперь действуют' : 'kit включён'
    plan.notes.push(`до этого обновления ключа kit не было: защиты kit не действовали, ${current}`)
  }
  if (trust === null) plan.notes.push('PR-flow доставлен')
  else if (trust === 'unknown') plan.notes.push('PR-flow доставлен, доверие к хукам не проверено, проверьте хуки через /hooks')
  else plan.notes.push(`PR-flow доставлен; одобрите хуки ${trust.unapproved.join(', ')} через /hooks`)
  return plan
}

const normalize = (config: Record<string, unknown>): Record<string, unknown> => {
  const { plugins, ...rest } = config
  return isObject(plugins) && Object.keys(plugins).length ? { ...rest, plugins } : rest
}

// Удаляет литеральную секцию [plugins."<key>"] и проверяет разобранный результат: изменена должна быть только эта запись.
export function removeCodexPlugin(text: string, key: string): string | undefined {
  const header = `[plugins."${key}"]`
  if (!text.split('\n').some(line => line.trim() === header)) return undefined
  const out: string[] = []
  let skipping = false
  for (const line of text.split('\n')) {
    if (/^\s*\[/.test(line)) skipping = line.trim() === header
    if (!skipping) out.push(line)
  }
  const result = out.join('\n')
  try {
    const before = parseCodexConfig(text)
    const { [key]: _removed, ...plugins } = (isObject(before.plugins) ? before.plugins : {}) as Record<string, unknown>
    return isDeepStrictEqual(normalize(parseCodexConfig(result)), normalize({ ...before, plugins })) ? result : undefined
  } catch {
    return undefined
  }
}

function instance(agent: 'claude' | 'codex', root: string, runner: Runner): Instance {
  if (!runner.has(agent)) return { unknown: `CLI ${agent} не найден` }
  const args = agent === 'claude' ? ['plugin', 'list', '--json'] : ['plugin', 'list', '--marketplace', 'ai-dev-kit', '--json']
  const result = runner.run(agent, args, root, { timeout: TIMEOUT, readOnly: true })
  if (result.code !== 0) return { unknown: `${agent} plugin list: код ${result.code}` }
  let doc: unknown
  try { doc = JSON.parse(result.stdout) } catch { return { unknown: `${agent} plugin list: не JSON` } }
  return agent === 'claude' ? claudeInstance(doc, root) : codexInstance(process.env.CODEX_HOME ?? join(homedir(), '.codex'), doc)
}

export function migratePrFlow(root: string, agents: Agent[], runner: Runner, before: Partial<Record<'claude' | 'codex', Record<string, unknown>>> = {}): Step {
  const warnings: string[] = []
  const step: Step = { id: 'pr-flow-keys', status: 'ok', warnings }
  const add = (agent: string, notes: string[]) => warnings.push(...notes.map(text => `${agent}: ${text}`))
  const fail = (reason: string) => { step.status = 'failed'; step.reason = step.reason ? `${step.reason}; ${reason}` : reason }
  for (const agent of ['claude', 'codex'] as const) {
    if (!agents.includes(agent)) continue                                      // невыбранный канал не трогаем
    try {
      const states = agent === 'claude' ? claudePlugins(root) : codexPlugins(root)
      if (!Object.hasOwn(states, LEGACY)) continue
      const delivery = states[KIT] === true
        ? checkDelivery(agent, instance(agent, root, runner))
        : checkDelivery(agent, { absent: true })
      const plan = planKeys(states, delivery, agent === 'claude' ? null : 'unknown', before[agent])
      add(agent, plan.warnings)
      // Экземпляр Codex пока не подтверждается (E7 пропущен): это не отказ шага, ключ сохраняется с предупреждением, иначе каждый update Codex был бы failed.
      const unconfirmed = agent === 'codex' && delivery.state === 'unknown'
      if (plan.failed && !unconfirmed) fail(`${agent}: миграция ключа pr-flow не завершена`)
      if (!plan.removeLegacy) {
        add(agent, plan.notes)
        continue
      }
      if (agent === 'claude') {
        const path = join(root, '.claude/settings.json')
        const doc = JSON.parse(readFileSync(path, 'utf8'))
        delete doc.enabledPlugins?.[LEGACY]
        writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`)
      } else {
        const next = removeCodexPlugin(readText(root, '.codex/config.toml'), LEGACY)
        if (next === undefined) {
          add(agent, ['запись pr-flow@ai-dev-kit в .codex/config.toml нельзя удалить автоматически без изменения других настроек: удалите её вручную'])
          fail('codex: ключ pr-flow не удалён')
          continue
        }
        writeFileSync(join(root, '.codex/config.toml'), next)
      }
      add(agent, plan.notes)
    } catch (error) {
      fail(`${agent}: ${(error as Error).message}`)
      add(agent, [`миграция ключа ${LEGACY} не завершена: проверьте настройки и повторите обновление`])
    }
  }
  return step
}
