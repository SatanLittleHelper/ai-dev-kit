import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { agentsMdCheck } from '../doctor/agents-md.mts'
import { confirmedChecks } from '../doctor/installed.mts'
import { writtenChecks, type Context } from '../doctor/written.mts'
import type { DoctorCheck } from '../doctor/report.mts'
import { checkSchema, loadRegistry } from '../registry.mts'
import { SUBMODULE, UpdateBlocked, detectAgents, resolveAgents } from '../update-config.mts'
import type { Runner } from '../update.mts'
import type { Agent, RegistryEntry } from '../types.mts'
import { renderStatusText } from './render.mts'

export type StatusOptions = { cwd: string; text: boolean; agents?: string }
export type ComponentState = 'ok' | 'warning' | 'error' | 'unchecked' | 'unreadable' | 'disabled'
export type StatusComponent = { id: string; agent: Agent | null; layer: 'written' | 'confirmed'; state: ComponentState; message: string }
export type StatusReport = {
  result: 'ok' | 'blocked'
  reason?: string
  fix?: string
  agents: Agent[]
  version: { kit: string; pinned: string }
  components: StatusComponent[]
}

const GIT_TIMEOUT = 5_000
// Коды status: 0 — состояние прочитано (в том числе с нечитаемым компонентом),
// 2 — диагностика невозможна. Нечитаемый компонент кода 2 не даёт (спека C2).
const CODES = { ok: 0, blocked: 2 } as const

function blocked(reason: string, fix?: string): StatusReport {
  return { result: 'blocked', reason, fix, agents: [], version: { kit: '', pinned: '' }, components: [] }
}

// Тон описательный, не проверочный: сломанный конфиг — компонент «не читается»,
// явно выключенный компонент помечается «отключён».
function stateOf(check: DoctorCheck): { state: ComponentState; message: string } {
  if (check.status === 'error' && check.id.includes(':written:config:')) {
    return { state: 'unreadable', message: `не читается — проверьте kit doctor (${check.message})` }
  }
  if (check.status === 'ok' && check.message.endsWith(' отключён')) return { state: 'disabled', message: check.message }
  return { state: check.status, message: check.message }
}

function inventory(options: StatusOptions, runner: Runner): StatusReport {
  const top = runner.run('git', ['rev-parse', '--show-toplevel'], options.cwd, { timeout: GIT_TIMEOUT })
  if (top.code !== 0) return blocked('это не git-репозиторий')
  let root: string
  try {
    if (!top.stdout.trim()) return blocked('git не вернул корень репозитория')
    root = realpathSync(top.stdout.trim())
  } catch (error) {
    return blocked(`не удалось открыть корень репозитория: ${(error as Error).message}`)
  }
  const kit = join(root, SUBMODULE)
  if (!existsSync(join(kit, 'registry/components.json'))) {
    const index = runner.run('git', ['ls-files', '--stage', '--', SUBMODULE], root, { timeout: GIT_TIMEOUT })
    if (index.code !== 0) return blocked(`не удалось проверить индекс git: ${index.stderr.trim()}`)
    if (index.stdout.startsWith('160000 ') && !existsSync(join(kit, '.git'))) {
      return blocked(`submodule ${SUBMODULE} не инициализирован`, `git submodule update --init ${SUBMODULE}`)
    }
    return blocked(existsSync(kit) ? `нет ${SUBMODULE}/registry/components.json` : `проект не использует ai-dev-kit: нет ${SUBMODULE}`)
  }
  // Состав без вопросов: аргумент → kit.agents → детект по файлам (цепочка читающих команд).
  const chosen = resolveAgents(root, options.agents)
  const agents = chosen ?? detectAgents(root)
  const registry = loadRegistry(kit)
  if (!registry.ok) return blocked(registry.message)
  const schema = checkSchema(registry.entries)
  if (schema.length) return blocked(`registry/components.json: ${schema.map(finding => finding.message).join(', ')}`)
  const context: Context = { root, entries: registry.entries as RegistryEntry[], runner }
  const written = writtenChecks(agents, context)
  const checks = [...written.checks]
  const reader = agents.find(agent => agent !== 'claude')
  if (reader) checks.push(agentsMdCheck(reader, context))
  checks.push(...agents.flatMap(agent => confirmedChecks(agent, context, written)))
  // Версии: HEAD сабмодуля и закреплённый индексом коммит — обе через читающие git-команды.
  const head = existsSync(join(kit, '.git'))
    ? runner.run('git', ['-C', kit, 'rev-parse', 'HEAD'], root, { timeout: GIT_TIMEOUT }).stdout.trim()
    : ''
  const pinned = runner.run('git', ['ls-files', '--stage', '--', SUBMODULE], root, { timeout: GIT_TIMEOUT })
    .stdout.match(/^160000 ([0-9a-f]{40})/)?.[1] ?? ''
  return {
    result: 'ok',
    agents,
    version: { kit: head, pinned },
    components: checks.map(check => {
      const { state, message } = stateOf(check)
      return { id: check.id, agent: check.agent, layer: check.layer, state, message }
    }),
  }
}

export function status(
  options: StatusOptions, runner: Runner,
): { code: 0 | 2; stdout: string; stderr: string } {
  let report: StatusReport
  try {
    report = inventory(options, runner)
  } catch (error) {
    // Контракт: невозможность инвентаря — код 2 с читаемой причиной, а не стек-трейс.
    report = error instanceof UpdateBlocked ? blocked(error.message)
      : blocked(`статус прервался: ${(error as Error).message}`)
  }
  return {
    code: CODES[report.result],
    stdout: options.text ? renderStatusText(report) : `${JSON.stringify(report, null, 2)}\n`,
    stderr: '',
  }
}
