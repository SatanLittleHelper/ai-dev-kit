import type { Agent, RegistryEntry } from './types.mts'
import { MARKETPLACE, STACK_PLUGINS } from './update-config.mts'

export type ClaudeRecord = { name: string; source?: unknown; strict?: boolean; skills?: string[] }

export const DELIVERY_KINDS: readonly string[] = ['skill-plugin', 'mod', 'external-plugin']

export function overrideOf(entry: RegistryEntry, agent: Agent): boolean | Record<string, unknown> | undefined {
  return entry.delivery?.[agent] as false | true | Record<string, unknown> | undefined
}

export function channelSource(e: RegistryEntry, agent: Agent): unknown | undefined {
  if (!DELIVERY_KINDS.includes(e.kind)) return undefined
  const o = overrideOf(e, agent)
  if (o === false) return undefined
  return typeof o === 'object' && o && 'source' in o ? o.source : e.source
}

export function projectClaudeMarketplace(entries: RegistryEntry[]): ClaudeRecord[] {
  const out: ClaudeRecord[] = []
  for (const e of entries) {
    const src = channelSource(e, 'claude')
    if (src === undefined) continue
    const o = overrideOf(e, 'claude')
    const rec: ClaudeRecord = { name: e.id, source: src }
    if (typeof o === 'object' && o) {
      if ('strict' in o) rec.strict = o.strict as boolean
      if ('skills' in o) rec.skills = o.skills as string[]
    }
    out.push(rec)
  }
  return out
}

export type CodexRecord = { name: string; source: unknown }

export function projectCodexMarketplace(entries: RegistryEntry[]): CodexRecord[] {
  const out: CodexRecord[] = []
  for (const e of entries) {
    const src = channelSource(e, 'codex')
    if (src === undefined) continue
    out.push({ name: e.id, source: src })
  }
  return out
}

export function projectOpenCode(entries: readonly RegistryEntry[]): { skills: string[]; plugins: string[] } {
  const skills: string[] = []
  const plugins: string[] = []
  for (const e of entries) {
    const override = overrideOf(e, 'opencode')
    if (override === false) continue
    const options = typeof override === 'object' ? override : undefined
    if (typeof options?.skillsFrom === 'string') skills.push(options.skillsFrom)
    if (e.kind === 'mod') plugins.push((options?.source ?? e.source) as string)
  }
  return { skills, plugins }
}

export function projectBasePlugins(entries: readonly RegistryEntry[]): string[] {
  return entries
    .filter(e => (e.kind === 'skill-plugin' || e.kind === 'mod') && overrideOf(e, 'claude') !== false)
    .map(e => e.id)
}

export function projectDependencies(entries: RegistryEntry[]): Array<{ plugin: string; marketplace: string; repo: string }> {
  return entries.filter(e => e.kind === 'external-tool').map(e => {
    const { marketplace, repo } = e.source as { marketplace: string; repo: string }
    return { plugin: e.id, marketplace, repo }
  })
}

// Стек-плагины: явное отключение (state===false) — короткое замыкание (как selectPlugins); включение — state===true или детект зависимости в package.json.
export function detectStackPlugins(entries: readonly RegistryEntry[], packageJsonText: string, states: Record<string, unknown>, agent: Agent): string[] {
  return Object.keys(STACK_PLUGINS).filter(name => {
    const state = states[`${name}@${MARKETPLACE}`]
    if (state === false) return false
    return entries.some(e => e.id === name && e.kind === 'external-plugin' && overrideOf(e, agent) !== false)
      && (state === true || packageJsonText.includes(`"${STACK_PLUGINS[name]}"`))
  })
}
