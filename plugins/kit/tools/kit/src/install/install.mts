import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { claudePlugins, resolveAgents, SUBMODULE, UpdateBlocked, validateAgentConfig } from '../update-config.mts'
import { checkSchema, loadRegistry } from '../registry.mts'
import { gitRoot, readExisting } from './io.mts'
import { bootstrapSteps, buildPlan } from './plan.mts'
import { applyArtifacts } from './apply.mts'
import { runSteps } from './execute.mts'
import { buildConfirmed, stampUnchecked, type Issue, type Summary } from './report.mts'
import { AGENTS } from '../types.mts'
import type { Runner } from '../update.mts'
import type { Agent } from '../types.mts'

export type InstallOptions = { cwd: string; agents?: string; dryRun?: boolean; noButtons?: boolean; bootstrap?: boolean | 'full' | 'update'; text?: boolean; components: string[] }
export type InstallReport = { result: 'ok' | 'failed' | 'blocked' | 'needs-input'; dryRun?: boolean; reason?: string; question?: string; agents?: { id: Agent; selected: boolean }[]; components: unknown[]; steps: unknown[]; issues?: Issue[]; summary?: Summary; restartAgents?: Agent[]; applied?: string[] }
const CODES = { ok: 0, failed: 1, blocked: 2, 'needs-input': 2 } as const
export function renderReport(r: InstallReport): string {
  const lines = [`результат: ${r.result}`]
  if (r.reason) lines.push(r.reason)
  if (r.question) lines.push(r.question, ...(r.agents ?? []).map(a => `[x] ${a.id}`))
  const comps = r.components as { id: string; channel: string; status: string; confirmed?: string; confirmedReason?: string; fix?: string }[]
  if (r.dryRun) {
    const by = (s: string) => comps.filter(c => c.status === s).length
    const planned = (r.steps as { status: string }[]).filter(s => s.status === 'planned').length
    lines.push(`запланировано: ${planned}`, `отключено: ${by('disabled')}`, `без артефактов: ${by('no-artifacts')}`)
    return `${lines.join('\n')}\n`
  }
  // Сверху — проблемы: компоненты с подтверждённым отказом и канал/bootstrap шаги (одна команда-починка на строку).
  for (const c of comps.filter(c => c.confirmed === 'failed')) lines.push(`${c.channel}: ${c.id} — не подтверждено → ${c.fix ?? 'kit install'}`)
  for (const i of r.issues ?? []) lines.push(`${i.command} — ${i.status}${i.fix ? ` → ${i.fix}` : ''}`)
  for (const c of comps.filter(c => c.confirmed !== 'failed')) lines.push(`${c.channel}: ${c.id} — ${c.status}${c.confirmed ? ` (${c.confirmed})` : ''}`)
  if (r.summary) lines.push(`итог: установлено ${r.summary.installed}, отключено ${r.summary.disabled}, без артефактов ${r.summary.noArtifacts}, ошибками ${r.summary.failed}, неподтверждено ${r.summary.unchecked}`)
  if (r.restartAgents?.length) lines.push(`Перезапустите: ${r.restartAgents.join(', ')}`)
  return `${lines.join('\n')}\n`
}
export function install(o: InstallOptions, runner: Runner): { code: 0 | 1 | 2; stdout: string; stderr: string } {
  const finish = (r: InstallReport) => ({ code: CODES[r.result], stdout: o.text ? renderReport(r) : `${JSON.stringify(r, null, 2)}\n`, stderr: '' })
  try {
    const root = gitRoot(runner, o.cwd)
    const kit = join(root, SUBMODULE)
    if (!existsSync(join(kit, 'registry/components.json'))) throw new UpdateBlocked(`проект не использует ai-dev-kit: нет ${SUBMODULE}`)
    validateAgentConfig(root)
    const agentsOpt = resolveAgents(root, o.agents)
    if (agentsOpt === null) return finish({ result: 'needs-input', question: 'Для каких агентов ставить кит? По умолчанию для всех: отметьте, кого исключить.', agents: AGENTS.map(id => ({ id, selected: true })), components: [], steps: [] })
    const agents = agentsOpt
    // превентивно: битый .claude/settings.json → UpdateBlocked (код 2) — только когда канал claude применяется
    if (agents.includes('claude')) claudePlugins(root)
    const registry = loadRegistry(kit)
    if (!registry.ok) throw new UpdateBlocked(registry.message)
    const schema = checkSchema(registry.entries)
    if (schema.length) throw new UpdateBlocked(schema.map(f => f.message).join(', '))
    const plan = buildPlan(registry.entries as never, agents, readExisting(root), { noButtons: Boolean(o.noButtons), components: o.components })
    // dry-run: НИ записей, НИ вызовов; показываем ПЛАН — компоненты + внешние шаги, которые были бы выполнены (U8).
    if (o.dryRun) return finish({ result: 'ok', dryRun: true, components: plan.components, steps: [...(o.bootstrap ? bootstrapSteps('full', agents) : []), ...plan.steps].map(s => ({ command: s.argv.join(' '), status: 'planned' as const })) })
    let applied: string[] | undefined
    try { applied = applyArtifacts(root, plan.artifacts).written } // запись может бросить generic Error (KIT_INSTALL_FAIL_APPLY) → failed, НЕ наружу
    catch (error) { return finish({ result: 'failed', reason: (error as Error).message, components: stampUnchecked(plan.components, 'exec не запускался'), steps: [] }) } // applied не выставляем: часть артефактов могла быть записана (отсутствие = неизвестно)
    // exec = bootstrap (по флагу прогона) + каналы; внешние CLI-шаги — только когда бинарь есть (bash-скрипты исполняются всегда)
    const exec = [...(o.bootstrap ? bootstrapSteps('full', agents) : []), ...plan.steps].filter(s => s.argv[0] === 'bash' || runner.has(s.argv[0]))
    const results = runSteps(exec, root, runner)
    // C3: подтверждение машины — один plugin list на канал, файловое для opencode; проблемы ≠ unchecked
    // RE-apply: читаем проект заново (exec мог переписать settings — напр. `marketplace add` роняет autoUpdate);
    // повторная запись идемпотентна и возвращает стёртое (паттерн install-mods.sh:64-66)
    const post = readExisting(root) // одно чтение после exec: источник и для RE-apply, и для codex-manual ветки
    try { applyArtifacts(root, buildPlan(registry.entries as never, agents, post, { noButtons: Boolean(o.noButtons), components: o.components }).artifacts) } catch { /* re-apply best-effort */ }
    // C5: в `ExecResult` появились наблюдательные `stdout`/`stderr` для update-агрегации — контракт install JSON
    // остаётся байтово прежним: наружу отдаём только прежние ключи.
    const wireSteps = results.map(({ stdout, stderr, ...rest }) => rest) // контекстная типизация от ExecResult[]
    const report = buildConfirmed(plan.components, results, agents, root, post, runner, registry.entries as never)
    const result = results.some(r => r.status === 'failed') || report.components.some(c => c.confirmed === 'failed') ? 'failed' : 'ok'
    return finish({ result, components: report.components, steps: wireSteps, issues: report.issues, summary: report.summary, restartAgents: report.restartAgents, applied })
  } catch (error) {
    if (!(error instanceof UpdateBlocked)) throw error // превентивные проверки дают UpdateBlocked; apply-throw перехвачен выше
    return finish({ result: 'blocked', reason: error.message, components: [], steps: [] })
  }
}
