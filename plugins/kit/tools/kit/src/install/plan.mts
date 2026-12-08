import { projectArtifacts, type Artifact } from '../adapter.mts'
import { createClaudeAdapter } from '../adapters/claude.mts'
import { createCodexAdapter } from '../adapters/codex.mts'
import { createOpenCodeAdapter } from '../adapters/opencode.mts'
import { MARKETPLACE, REPO } from '../adapters/shared.mts'
import { detectStackPlugins, overrideOf, projectBasePlugins, projectOpenCode } from '../project.mts'
import { codexPluginNames } from '../adapters/codex.mts'
import { parseCodexConfig, SUBMODULE } from '../update-config.mts'
import { join } from 'node:path'
import { isObject, type Agent, type RegistryEntry } from '../types.mts'

export type ComponentStatus = 'installed' | 'disabled' | 'no-artifacts'
export type Component = { id: string; channel: Agent; status: ComponentStatus }
export type InstallPlan = { artifacts: Artifact[]; components: Component[]; steps: Step[] }
export type BuildOptions = { noButtons?: boolean; components?: string[] }

export const settingsDoc = (existing: Record<string, string>): Record<string, unknown> => {
  const text = existing['.claude/settings.json']
  if (!text?.trim()) return {}
  try { const d = JSON.parse(text); return isObject(d.enabledPlugins) ? d.enabledPlugins : {} } catch { return {} }
}
export function channelStates(agent: Agent, existing: Record<string, string>): Record<string, unknown> {
  if (agent === 'codex') {
    const c = existing['.codex/config.toml']
    if (!c?.trim()) return {}
    const cfg = parseCodexConfig(c)
    const p = isObject(cfg.plugins) ? (cfg.plugins as Record<string, unknown>) : {}
    return Object.fromEntries(Object.entries(p).map(([k, v]) => [k, isObject(v) && 'enabled' in v ? v.enabled : true]))
  }
  return settingsDoc(existing) // claude (и opencode — без плагин-состояний)
}
// ЕДИНОЕ множество плагин-id канала = базовые (skill-plugin/mod) ∪ стек (детект package.json или явные имена из subset).
// External-plugin вне этого множества НЕ попадает (нет `plugin add`/`install`, нет `installed`) — против over-emission.
export function channelPluginIds(scoped: RegistryEntry[], agent: Agent, stack: string[]): string[] {
  if (agent === 'claude') return [...new Set([...projectBasePlugins(scoped), ...stack])]
  if (agent === 'codex') return [...new Set(codexPluginNames(scoped, stack))]
  return []
}
// membership записИ в канале — то же множество, что у exec-шагов (без парсинга чужих артефактов)
const inChannel = (entry: RegistryEntry, agent: Agent, scoped: RegistryEntry[], stack: string[]): boolean => {
  if (agent === 'opencode') { const { skills, plugins } = projectOpenCode([entry]); return skills.length > 0 || plugins.length > 0 }
  return channelPluginIds(scoped, agent, stack).includes(entry.id)
}
const adapters = (stack: string[]): Record<Agent, () => ReturnType<typeof createClaudeAdapter>> => ({
  claude: () => createClaudeAdapter({ stackPlugins: stack }), codex: () => createCodexAdapter({ stackPlugins: stack }), opencode: () => createOpenCodeAdapter(),
})
const REPO_URL = () => process.env.AI_DEV_KIT_REPO ?? REPO
const CODEX_SRC = () => process.env.AI_DEV_KIT_CODEX_SOURCE ?? `git@github.com:${REPO}.git`
// data-driven шаг: guard — пропуск если уже сделано; onFail.retry — upgrade-retry; onFail.warn — || true.
export type Step = { argv: string[]; guard?: { argv: string[]; match: string }; onFail?: { retry: string[][] } | { warn: true } }

// argv ровно нынешних обёрток; ids = base∪stack (channelPluginIds) с enable-фильтром (state!==false); env-оверрайд.
// mode 'fresh' — plugin install; mode 'update' — install для НЕДОСТАЮЩИХ + plugin update (БЕЗ --scope) для установленных.
export function channelSteps(scoped: RegistryEntry[], agent: Agent, existing: Record<string, string>, mode: 'fresh' | 'update', stack: string[]): Step[] {
  const states = channelStates(agent, existing)
  const ids = channelPluginIds(scoped, agent, stack).filter(n => states[`${n}@${MARKETPLACE}`] !== false)
  if (agent === 'claude') {
    const steps: Step[] = mode === 'update'
      ? [{ argv: ['claude', 'plugin', 'marketplace', 'update', MARKETPLACE], onFail: { warn: true } }]
      : [{ argv: ['claude', 'plugin', 'marketplace', 'add', REPO_URL(), '--scope', 'project'], onFail: { warn: true } }]
    for (const id of ids) {
      const present = states[`${id}@${MARKETPLACE}`] === true
      steps.push(mode === 'update' && present
        ? { argv: ['claude', 'plugin', 'update', `${id}@${MARKETPLACE}`] }
        : { argv: ['claude', 'plugin', 'install', `${id}@${MARKETPLACE}`, '--scope', 'project'] })
    }
    return steps
  }
  if (agent === 'codex') {
    // C5: в update-режиме upgrade — аналог prepare (сбой = warning, не фатален); в fresh — как был.
    const steps: Step[] = mode === 'update' ? [{ argv: ['codex', 'plugin', 'marketplace', 'upgrade', MARKETPLACE], onFail: { warn: true } }]
      : [{ argv: ['codex', 'plugin', 'marketplace', 'add', CODEX_SRC()], guard: { argv: ['codex', 'plugin', 'marketplace', 'list', '--json'], match: MARKETPLACE }, onFail: { warn: true } }]
    for (const id of ids) steps.push({ argv: ['codex', 'plugin', 'add', `${id}@${MARKETPLACE}`], onFail: { retry: [['codex', 'plugin', 'marketplace', 'upgrade', MARKETPLACE], ['codex', 'plugin', 'add', `${id}@${MARKETPLACE}`]] } })
    return steps
  }
  return [] // opencode: файловая часть (AGENTS.md/opencode.jsonc) — артефакты, без CLI-шагов
}

// стек на канал: bare (subset пуст) → авто-детект; названный external-plugin из subset → включаем
// C5: пути артефактов по каналам — те же проекции, что закладывает buildPlan (контент не нужен).
// Нужны отчёту update для файловой атрибуции `updated` (opencode без CLI-шагов и fallback-файлы каналов).
export function channelArtifactPaths(entries: RegistryEntry[], agents: Agent[], existing: Record<string, string>): Map<Agent, Set<string>> {
  const out = new Map<Agent, Set<string>>()
  for (const agent of agents) {
    const stack = stackFor(agent, entries, entries, [], existing)
    try { out.set(agent, new Set(projectArtifacts(adapters(stack)[agent](), entries, existing).map(a => a.path))) }
    catch { out.set(agent, new Set()) } // адаптер бросает (например, неполная цепочка правил) → пустое множество: атрибуция деградирует к CLI, отчёт не падает
  }
  return out
}

export function stackFor(agent: Agent, entries: RegistryEntry[], scoped: RegistryEntry[], subset: string[], existing: Record<string, string>): string[] {
  const auto = subset.length === 0 ? detectStackPlugins(entries, existing['package.json'] ?? '', channelStates(agent, existing), agent) : []
  const named = subset.length > 0 ? scoped.filter(e => e.kind === 'external-plugin' && subset.includes(e.id) && overrideOf(e, agent) !== false).map(e => e.id) : []
  return [...new Set([...auto, ...named])]
}

export function buildPlan(entries: RegistryEntry[], agents: Agent[], existing: Record<string, string>, opts: BuildOptions = {}): InstallPlan {
  const subset = opts.components?.length ? opts.components : []
  let scoped = opts.noButtons ? entries.filter(e => !(e.kind === 'mod' && e.id === 'quick-actions')) : entries
  if (subset.length) scoped = scoped.filter(e => subset.includes(e.id))
  const components: Component[] = []; const artifacts: Artifact[] = []; const steps: Step[] = []
  // Адаптерам (codex/opencode строят AGENTS.md) нужна ПОЛНАЯ цепочка правил — независимо от позиционного subset
  const forAdapter = subset.length ? [...scoped, ...entries.filter(e => e.kind === 'rule' && !scoped.includes(e))] : scoped
  for (const agent of agents) {
    const stack = stackFor(agent, entries, scoped, subset, existing)
    artifacts.push(...projectArtifacts(adapters(stack)[agent](), forAdapter, existing))
    for (const entry of scoped) {
      if (overrideOf(entry, agent) === false) components.push({ id: entry.id, channel: agent, status: 'disabled' })
      else if (!inChannel(entry, agent, scoped, stack)) components.push({ id: entry.id, channel: agent, status: 'no-artifacts' })
      else components.push({ id: entry.id, channel: agent, status: 'installed' })
    }
    steps.push(...channelSteps(scoped, agent, existing, 'fresh', stack))
  }
  return { artifacts, components, steps }
}

// Общие для install (setup.sh-прогон='full') и kit update ('update'): хуки/зависимости/defaults/legacy.
export function bootstrapSteps(bootstrap: 'full' | 'update', agents: Agent[]): Step[] {
  const codex = agents.includes('codex'), claude = agents.includes('claude')
  const steps: Step[] = []
  if (bootstrap === 'full') steps.push({ argv: ['bash', join(SUBMODULE, 'rules/hooks/install-hook.sh')] }) // только setup.sh-прогон
  steps.push({ argv: ['bash', join(SUBMODULE, 'rules/hooks/install-kit-sync.sh'), ...(codex ? ['--codex'] : [])] })
  steps.push({ argv: ['bash', join(SUBMODULE, 'rules/hooks/install-flow-guard.sh'), ...(codex ? ['--codex'] : [])] })
  steps.push({ argv: ['bash', join(SUBMODULE, 'rules/hooks/install-pre-push.sh')] })
  if (claude) steps.push({ argv: ['bash', join(SUBMODULE, 'dependencies/install.sh'), ...(bootstrap === 'update' ? ['--update'] : [])] })
  steps.push({ argv: ['bash', join(SUBMODULE, 'defaults/install-dev-conventions.sh')] })
  if (bootstrap === 'full') steps.push({ argv: ['bash', join(SUBMODULE, 'mods/migrate-legacy-skills.sh')] }) // НЕ для update (update-steps U11: migrate===false)
  return steps
}
