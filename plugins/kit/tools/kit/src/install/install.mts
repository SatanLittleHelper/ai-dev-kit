import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { claudePlugins, resolveAgents, SUBMODULE, UpdateBlocked, validateAgentConfig } from '../update-config.mts'
import { checkSchema, loadRegistry } from '../registry.mts'
import { gitRoot, readExisting } from './io.mts'
import { bootstrapSteps, buildPlan } from './plan.mts'
import { applyArtifacts } from './apply.mts'
import { runSteps } from './execute.mts'
import { AGENTS } from '../types.mts'
import type { Runner } from '../update.mts'
import type { Agent } from '../types.mts'

export type InstallOptions = { cwd: string; agents?: string; dryRun?: boolean; noButtons?: boolean; bootstrap?: boolean | 'full' | 'update'; text?: boolean; components: string[] }
export type InstallReport = { result: 'ok' | 'failed' | 'blocked' | 'needs-input'; dryRun?: boolean; reason?: string; question?: string; agents?: { id: Agent; selected: boolean }[]; components: unknown[]; steps: unknown[] }
const CODES = { ok: 0, failed: 1, blocked: 2, 'needs-input': 2 } as const
export function renderReport(r: InstallReport): string {
  const lines = [`результат: ${r.result}`]
  if (r.reason) lines.push(r.reason)
  if (r.question) lines.push(r.question, ...(r.agents ?? []).map(a => `[x] ${a.id}`))
  for (const c of r.components as { id: string; channel: string; status: string }[]) lines.push(`${c.channel}: ${c.id} — ${c.status}`)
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
    try { applyArtifacts(root, plan.artifacts) } // запись может бросить generic Error (KIT_INSTALL_FAIL_APPLY) → failed, НЕ наружу
    catch (error) { return finish({ result: 'failed', reason: (error as Error).message, components: plan.components, steps: [] }) }
    // exec = bootstrap (по флагу прогона) + каналы; внешние CLI-шаги — только когда бинарь есть (bash-скрипты исполняются всегда)
    const exec = [...(o.bootstrap ? bootstrapSteps('full', agents) : []), ...plan.steps].filter(s => s.argv[0] === 'bash' || runner.has(s.argv[0]))
    const results = runSteps(exec, root, runner)
    // RE-apply: ЗАНОВО читаем проект и артефакты (exec мог переписать settings — напр. `marketplace add` роняет autoUpdate);
    // повторная запись идемпотентна и возвращает стёртое (паттерн install-mods.sh:64-66)
    try { applyArtifacts(root, buildPlan(registry.entries as never, agents, readExisting(root), { noButtons: Boolean(o.noButtons), components: o.components }).artifacts) } catch { /* re-apply best-effort */ }
    const result = results.some(r => r.status === 'failed') ? 'failed' : 'ok'
    return finish({ result, components: plan.components, steps: results })
  } catch (error) {
    if (!(error instanceof UpdateBlocked)) throw error // превентивные проверки дают UpdateBlocked; apply-throw перехвачен выше
    return finish({ result: 'blocked', reason: error.message, components: [], steps: [] })
  }
}
