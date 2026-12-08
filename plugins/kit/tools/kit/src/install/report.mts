import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { installedListing } from '../doctor/installed.mts'
import { canInstallCodexPlugin } from '../doctor/written.mts'
import { projectOpenCode } from '../project.mts'
import { MARKETPLACE, SUBMODULE } from '../update-config.mts'
import type { Runner } from '../update.mts'
import type { Agent, RegistryEntry } from '../types.mts'
import type { ExecResult } from './execute.mts'
import type { Component } from './plan.mts'

export type Confirmed = 'ok' | 'failed' | 'unchecked'
export type ReportComponent = Component & { confirmed?: Confirmed; confirmedReason?: string; exec?: string[]; fix?: string }
export type Issue = { command: string; status: 'failed' | 'warned'; reason?: string; fix?: string }
export type Summary = { installed: number; disabled: number; noArtifacts: number; failed: number; unchecked: number; restartAgents: Agent[] }

const isChannel = (a: Agent): a is 'claude' | 'codex' => a === 'claude' || a === 'codex'

// Токен плагина в команде install/add/update (marketplace add URL и `--marketplace ai-dev-kit` не матчатся).
const PLUGIN_TOKEN = new RegExp(`^[^\\s/@]+@${MARKETPLACE}$`)
export const ownedId = (command: string): string | null => {
  const tok = command.split(' ').find(t => PLUGIN_TOKEN.test(t))
  if (!tok) return null
  if (!/\bplugin (install|add|update)\b/.test(command)) return null
  return tok.slice(0, tok.indexOf('@'))
}

const relPath = (root: string, p: string) => resolve(root, p.startsWith('./') ? join(SUBMODULE, p.slice(2)) : p)

// opencode: тот же источник путей, что у адаптера (projectOpenCode), файловое подтверждение без plugin list.
// [отклонение от буквы спеки]: not вызов doctor fileChecks — он project-wide, а отчёту нужна оценка по компоненте.
function opencodeConfirmed(entry: RegistryEntry | undefined, root: string): { status: Confirmed; reason?: string } {
  if (!entry) return { status: 'ok' } // нет реестровой записи → нечего проверять в файлах
  const { skills, plugins } = projectOpenCode([entry])
  for (const dir of skills.map(s => relPath(root, s))) {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return { status: 'failed', reason: `${dir}: каталог скиллов отсутствует` }
    for (const child of readdirSync(dir)) {
      const skillMd = join(dir, child, 'SKILL.md')
      if (statSync(join(dir, child)).isDirectory() && !existsSync(skillMd)) return { status: 'failed', reason: `${skillMd}: отсутствует SKILL.md` }
    }
  }
  for (const p of plugins.map(s => relPath(root, s))) if (!existsSync(p)) return { status: 'failed', reason: `${p}: отсутствует` }
  return { status: 'ok' }
}

export function stampUnchecked(components: Component[], reason: string): ReportComponent[] {
  return components.map(c => ({ ...c, confirmed: 'unchecked', confirmedReason: reason }))
}

export function buildConfirmed(
  components: Component[], results: ExecResult[], agents: Agent[], root: string,
  existing: Record<string, string>, runner: Runner, entries: RegistryEntry[],
): { components: ReportComponent[]; issues: Issue[]; summary: Summary; restartAgents: Agent[] } {
  const lists = new Map<'claude' | 'codex', ReturnType<typeof installedListing>>()
  const listing = (a: 'claude' | 'codex') => { if (!lists.has(a)) lists.set(a, installedListing(a, root, runner)); return lists.get(a)! }
  const execOf = new Map<string, string[]>() // ключ `${channel}:${id}` → статусы своих шагов
  const restart = new Set<Agent>()
  const issues: Issue[] = []
  for (const r of results) {
    const channel = r.command.split(' ')[0] as Agent
    const id = ownedId(r.command)
    if (id && isChannel(channel)) {
      const key = `${channel}:${id}`
      const list = execOf.get(key) ?? []
      list.push(r.status)
      execOf.set(key, list)
      if (r.status === 'ok') restart.add(channel)
      if (r.status === 'failed') issues.push({ command: r.command, status: 'failed', reason: r.reason, fix: `install ${id} --agents ${channel}` })
    }
    if ((!id || !isChannel(channel)) && (r.status === 'failed' || r.status === 'warned')) {
      issues.push({ command: r.command, status: r.status, reason: r.reason, fix: r.command }) // повтор идемпотентного argv
    }
  }
  const out: ReportComponent[] = components.map(c => {
    const exec = execOf.get(`${c.channel}:${c.id}`)
    if (c.status !== 'installed') return { ...c, ...(exec ? { exec } : {}) }
    if (c.channel === 'opencode') {
      const ec = opencodeConfirmed(entries.find(e => e.id === c.id), root)
      return {
        ...c, ...(exec ? { exec } : {}), confirmed: ec.status,
        ...(ec.reason ? { confirmedReason: ec.reason } : {}),
        ...(ec.status === 'failed' ? { fix: `install ${c.id} --agents opencode` } : {}),
      }
    }
    if (!isChannel(c.channel)) return { ...c, ...(exec ? { exec } : {}) }
    const l = listing(c.channel)
    if ('reason' in l) return { ...c, ...(exec ? { exec } : {}), confirmed: 'unchecked' as Confirmed, confirmedReason: l.reason }
    const present = l.installed.has(`${c.id}@${MARKETPLACE}`)
    if (present) return { ...c, ...(exec ? { exec } : {}), confirmed: 'ok' as Confirmed }
    const fix = c.channel === 'codex'
      ? canInstallCodexPlugin(existing['.codex/config.toml'] ?? '', `${c.id}@${MARKETPLACE}`)
        ? `install ${c.id} --agents codex`
        : `установите плагин в Codex командой codex plugin add ${c.id}@${MARKETPLACE}`
      : `install ${c.id} --agents ${c.channel}`
    return { ...c, ...(exec ? { exec } : {}), confirmed: 'failed' as Confirmed, fix }
  })
  const restartAgents = agents.filter(a => restart.has(a))
  const summary: Summary = {
    installed: out.filter(c => c.status === 'installed').length,
    disabled: out.filter(c => c.status === 'disabled').length,
    noArtifacts: out.filter(c => c.status === 'no-artifacts').length,
    failed: out.filter(c => c.confirmed === 'failed').length,
    unchecked: out.filter(c => c.confirmed === 'unchecked').length,
    restartAgents,
  }
  return { components: out, issues, summary, restartAgents }
}
