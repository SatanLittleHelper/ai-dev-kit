import { join } from 'node:path'
import { SUBMODULE, UpdateBlocked, resolveAgents } from './update-config.mts'
import { detectAgents } from './doctor/agents.mts'
import { gitRoot } from './install/io.mts'
import { install } from './install/install.mts'
import { submoduleState } from './doctor/preconditions.mts'
import { writtenChecks, type Context } from './doctor/written.mts'
import { confirmedChecks } from './doctor/installed.mts'
import { agentsMdCheck } from './doctor/agents-md.mts'
import { nodeCheck } from './doctor/doctor.mts'
import { loadRegistry } from './registry.mts'
import type { Runner } from './update.mts'
import type { Agent, RegistryEntry } from './types.mts'
import type { DoctorCheck } from './doctor/report.mts'

export type SetupOptions = { cwd: string; text: boolean }
const CODEX_HOOKS_LIMIT = 'Codex: откройте проект в Codex и одобрите хуки task-flow через /hooks (один раз; после изменения скрипта — снова)'
const OPENCODE_HOT_LIMIT = 'OpenCode перечитывает конфиг на лету — перезапуск приложения не требуется'
export type SetupReport = { result: 'ok' | 'failed'; agents: Agent[]; agentsFrom: 'config' | 'files'; install: unknown; diagnostics: DoctorCheck[]; limits: string[] }
const blocked = (reason: string, fix?: string) => ({ code: 2 as const, stdout: '', stderr: `${[reason, fix && `выполни: ${fix}`].filter(Boolean).join('\n')}\n` })

export function renderSetupText(r: SetupReport): string {
  const e = r.install as { applied?: string[]; steps?: { command: string; status: string }[]; components?: { id: string; status: string }[]; restartAgents?: Agent[] }
  const okSteps = (e.steps ?? []).filter(x => x.status === 'ok').map(x => x.command)
  const doneSteps = (e.steps ?? []).filter(x => x.status === 'skipped' || x.status === 'warned').map(x => `${x.command} (${x.status})`)
  const disabled = (e.components ?? []).filter(c => c.status === 'disabled').map(c => `${c.id} — отключён в проекте`)
  const unchanged: string[] = (e.applied ?? []).length === 0 && (e.components ?? []).some(c => c.status === 'installed') ? ['артефакты без изменений'] : []
  const actions = [
    ...r.diagnostics.filter(c => c.status === 'error').map(c => `[error] ${c.id}: ${c.message}${c.fix ? ` → ${c.fix}` : ''}`),
    // presence-зоны (cli/plannotator-cli) уже озвучены в limits — не дублировать тем же фактом
    ...r.diagnostics.filter(c => c.status === 'warning' && !isPresence(c)).map(c => `[warning] ${c.id}: ${c.message}`),
    ...r.limits.map(l => `- ${l}`),
    ...(e.restartAgents?.length ? [`Перезапустите: ${e.restartAgents.join(', ')}`] : []),
  ]
  // 'blocked' сюда не доходит: предусловия и install-blocked возвращаются stderr-формой blocked() (код 2)
  return [
    `результат: ${r.result}`,
    `агенты: ${r.agents.join(', ')} (${r.agentsFrom === 'config' ? 'из kit.agents' : 'определены по файлам проекта'})`,
    'подготовлено:', ...((e.applied ?? []).map(p => `  + ${p}`)), ...okSteps.map(s => `  · ${s}`),
    'уже было:', ...unchanged.map(s => `  · ${s}`), ...doneSteps.map(s => `  · ${s}`), ...disabled.map(s => `  · ${s}`),
    'требует действий:', ...actions.map(a => `  ${a}`),
    '',
  ].join('\n')
}

const outsideEnvelope = (c: DoctorCheck): boolean => {
  if (c.id.includes(':confirmed:installed:')) return false
  if (c.layer === 'written' && !c.id.includes(':agents-md')) return false
  return true
}
const isPresence = (c: DoctorCheck): boolean => /:confirmed:(cli|plannotator-cli)$/.test(c.id)

function diagnosticsOf(root: string, agents: Agent[], runner: Runner, nodeVersion: string): { diagnostics: DoctorCheck[]; limits: string[] } {
  const registry = loadRegistry(join(root, SUBMODULE)) // гейт как в doctor.mts (moved code keeps its validation)
  if (!registry.ok) throw new UpdateBlocked(registry.message)
  const context: Context = { root, entries: registry.entries as RegistryEntry[], runner }
  const written = writtenChecks(agents, context)
  const checks: DoctorCheck[] = [nodeCheck(nodeVersion), ...written.checks]
  const reader = agents.find(a => a !== 'claude')
  if (reader) checks.push(agentsMdCheck(reader, context))
  checks.push(...agents.flatMap(a => confirmedChecks(a, context, written)))
  const limits: string[] = []
  const diagnostics = checks.filter(outsideEnvelope).map(c => {
    // отсутствие CLI агента (`cli`) — warning у doctor; plannotator-cli — doctor-error, понижаем:
    // штатное «ещё не поставлено» не должно давать код 1. limits — для ЛЮБОЙ isPresence ≠ ok.
    if (isPresence(c) && c.status !== 'ok') {
      const name = c.id.endsWith('plannotator-cli') ? 'plannotator' : c.agent as string
      limits.push(`${name} не найден в PATH — установите ${name} и повторите setup (проверка: ${name} --version)`)
      return { ...c, status: 'warning' as const }
    }
    return c
  })
  return { diagnostics, limits }
}

const codeOf = (installFailed: boolean, diagnostics: DoctorCheck[]): 0 | 1 =>
  installFailed || diagnostics.some(c => c.status === 'error') ? 1 : 0

export function setup(o: SetupOptions, runner: Runner, nodeVersion: string = process.versions.node): { code: 0 | 1 | 2; stdout: string; stderr: string } {
  try {
    const root = gitRoot(runner, o.cwd) // вне git → UpdateBlocked('это не git-репозиторий')
    const state = submoduleState(runner, root)
    if (state.kind === 'index-error') return blocked(`не удалось проверить индекс git: ${state.stderr}`)
    if (state.kind === 'not-initialized') return blocked(`submodule ${SUBMODULE} не инициализирован`, `git submodule update --init ${SUBMODULE}`)
    if (state.kind === 'stale-pointer') return blocked(`submodule ${SUBMODULE} отстал: указатель не совпадает с рабочим деревом`, `git submodule update --init --remote ${SUBMODULE}`)
    if (state.kind === 'no-registry') return blocked(`нет ${SUBMODULE}/registry/components.json`)
    if (state.kind === 'absent') return blocked(`проект не использует ai-dev-kit: нет ${SUBMODULE}`)
    // Агенты — только из проекта (без tty и без needs-input): kit.agents → детект по файлам.
    const chosen = resolveAgents(root)
    const agents = chosen ?? detectAgents(root)
    const agentsFrom = (chosen ? 'config' : 'files') as 'config' | 'files'
    const res = install({ cwd: root, agents: agents.join(','), bootstrap: 'full', components: [], text: false }, runner)
    const envelope = JSON.parse(res.stdout)
    // install перехватывает UpdateBlocked сам (envelope.result='blocked', res.code=2) — до setup-try/catch он не доходит.
    if (envelope.result === 'needs-input') return blocked(envelope.question ?? 'install не смог определить агентов', 'kit install --agents <claude,codex,opencode>')
    if (res.code === 2 || envelope.result === 'blocked') return blocked(envelope.reason ?? 'install заблокирован')
    const { diagnostics, limits } = diagnosticsOf(root, agents, runner, nodeVersion)
    if (agents.includes('codex')) limits.push(CODEX_HOOKS_LIMIT)
    if (agents.includes('opencode')) limits.push(OPENCODE_HOT_LIMIT)
    const code = codeOf(res.code === 1, diagnostics)
    const report: SetupReport = { result: code === 1 ? 'failed' : 'ok', agents, agentsFrom, install: envelope, diagnostics, limits }
    return { code, stdout: o.text ? renderSetupText(report) : `${JSON.stringify(report, null, 2)}\n`, stderr: '' }
  } catch (error) {
    return blocked(error instanceof UpdateBlocked ? error.message : `setup прервался: ${(error as Error).message}`)
  }
}
