import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { Runner } from '../update.mts'
import { resolveAgents, SUBMODULE, UpdateBlocked } from '../update-config.mts'
import type { Agent, RegistryEntry } from '../types.mts'
import { checkSchema, loadRegistry } from '../registry.mts'
import { agentsMdCheck } from './agents-md.mts'
import { confirmedChecks } from './installed.mts'
import { writtenChecks, type Context } from './written.mts'
import { check, renderDoctorText, summarize, type DoctorCheck, type DoctorReport } from './report.mts'

export type DoctorOptions = { cwd: string; text: boolean; agents?: string }

const NODE_MAJOR = 24
const CODES = { ok: 0, failed: 1, blocked: 2 } as const

function blocked(reason: string, fix?: string): DoctorReport {
  return { result: 'blocked', reason, fix, agents: [], checks: [], summary: summarize([]) }
}

function detectAgents(root: string): Agent[] {
  return [
    'claude',
    ...(existsSync(join(root, '.codex')) ? ['codex' as const] : []),
    ...(existsSync(join(root, 'opencode.jsonc')) ? ['opencode' as const] : []),
  ]
}

function nodeCheck(version: string): DoctorCheck {
  return Number(version.split('.')[0]) >= NODE_MAJOR
    ? check(null, 'confirmed', 'node', 'ok', `Node.js ${version}`)
    : check(null, 'confirmed', 'node', 'error', `Node.js ${version}: нужна версия ${NODE_MAJOR} или новее`,
      `установите Node.js ${NODE_MAJOR}`)
}

function diagnose(options: DoctorOptions, runner: Runner, nodeVersion: string): DoctorReport {
  const top = runner.run('git', ['rev-parse', '--show-toplevel'], options.cwd, { timeout: 5_000 })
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
    const index = runner.run('git', ['ls-files', '--stage', '--', SUBMODULE], root, { timeout: 5_000 })
    if (index.code !== 0) return blocked(`не удалось проверить индекс git: ${index.stderr.trim()}`)
    if (index.stdout.startsWith('160000 ') && !existsSync(join(kit, '.git'))) {
      return blocked(`submodule ${SUBMODULE} не инициализирован`, `git submodule update --init ${SUBMODULE}`)
    }
    return blocked(existsSync(kit) ? `нет ${SUBMODULE}/registry/components.json` : `проект не использует ai-dev-kit: нет ${SUBMODULE}`)
  }
  const chosen = resolveAgents(root, options.agents)
  const agents = chosen ?? detectAgents(root)
  const registry = loadRegistry(kit)
  if (!registry.ok) return blocked(registry.message)
  const schema = checkSchema(registry.entries)
  if (schema.length) return blocked(`registry/components.json: ${schema.map(finding => finding.message).join(', ')}`)
  const context: Context = { root, entries: registry.entries as RegistryEntry[], runner }
  const written = writtenChecks(agents, context)
  const checks = [nodeCheck(nodeVersion), ...written.checks]
  const reader = agents.find(agent => agent !== 'claude')
  if (reader) checks.push(agentsMdCheck(reader, context))
  checks.push(...agents.flatMap(agent => confirmedChecks(agent, context, written)))
  const summary = summarize(checks)
  return {
    result: summary.error ? 'failed' : 'ok',
    agents,
    agentsFrom: options.agents !== undefined ? 'argument' : chosen ? 'config' : 'files',
    checks,
    summary,
  }
}

export function doctor(
  options: DoctorOptions, runner: Runner, nodeVersion: string = process.versions.node,
): { code: 0 | 1 | 2; stdout: string; stderr: string } {
  let report: DoctorReport
  try {
    report = diagnose(options, runner, nodeVersion)
  } catch (error) {
    // Контракт: любой сбой диагностики — код 2 с читаемой причиной, а не стек-трейс.
    report = error instanceof UpdateBlocked ? blocked(error.message)
      : blocked(`диагностика прервалась: ${(error as Error).message}`)
  }
  return {
    code: CODES[report.result],
    stdout: options.text ? renderDoctorText(report) : `${JSON.stringify(report, null, 2)}\n`,
    stderr: '',
  }
}
