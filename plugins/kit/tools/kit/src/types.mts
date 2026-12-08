export type Agent = 'claude' | 'codex' | 'opencode'
export type Check = 'registry-schema' | 'parity-claude' | 'parity-codex' | 'parity-opencode' | 'fs-paths' | 'fs-inventory' | 'parity-setup' | 'parity-dependencies' | 'parity-rules' | 'parity-forgejo' | 'parity-pr-flow' | 'guards'
export type Finding = { check: Check; message: string; channel?: Agent; expected?: string; actual?: string }
export type Report = { ok: boolean; code: 0 | 1 | 2; findings: Finding[] }
export type RegistryEntry = { id: string; kind: string; title?: string; description?: string; imports?: unknown; source?: unknown; delivery?: Record<string, unknown> }

export const KINDS: readonly string[] = ['skill-plugin', 'skill', 'mod', 'external-plugin', 'external-tool', 'rule', 'tool']
export const AGENTS: readonly Agent[] = ['claude', 'codex', 'opencode']
export const GIT_URL_RE = /^https:\/\/github\.com\/.+\.git$/
export const SHA_RE = /^[0-9a-f]{40}$/

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Значения всегда из JSON.parse — сериализация полная, циклов и BigInt не бывает.
export function json(value: unknown): string {
  return JSON.stringify(value) ?? 'null'
}

export const nameOf = (v: unknown): string => typeof v === 'string' ? v : json(v)
