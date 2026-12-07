import { readFileSync, renameSync, writeFileSync, openSync, closeSync, fchmodSync, rmSync, statSync, existsSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { pluginCopies } from './copies.mts'
import { renderBasePlugins, renderManifests, renderOpenCodeSkills, renderRuleImports, claudeManifest, codexManifest } from './generate.mts'
import { checkSchema, loadRegistry } from './registry.mts'
import type { Finding, RegistryEntry, Report } from './types.mts'

export function generate(root: string, check: boolean): Report {
  const registry = loadRegistry(root)
  if (!registry.ok) return { ok: false, code: 2, findings: [{ check: 'registry-schema', message: registry.message }] }
  const findings = checkSchema(registry.entries)
  if (findings.length) return { ok: false, code: 2, findings }
  const entries = registry.entries as RegistryEntry[]
  const drift: Finding[] = []
  try {
    const artifacts = renderManifests(entries)
    artifacts.set('setup.sh', renderBasePlugins(entries, readFileSync(join(root, 'setup.sh'), 'utf8')))
    artifacts.set('opencode.jsonc', renderOpenCodeSkills(entries, readFileSync(join(root, 'opencode.jsonc'), 'utf8')))
    artifacts.set('rules/RULES.md', renderRuleImports(entries, readFileSync(join(root, 'rules/RULES.md'), 'utf8')))
    const checks: Record<string, Finding['check']> = {
      [claudeManifest]: 'parity-claude',
      [codexManifest]: 'parity-codex',
      'setup.sh': 'parity-setup',
      'opencode.jsonc': 'parity-opencode',
      'rules/RULES.md': 'parity-rules',
    }
    const copy = pluginCopies(root)
    for (const [path, { content, check: name }] of copy.files) {
      artifacts.set(path, content)
      checks[path] = name
    }
    const changes = []
    for (const [path, content] of artifacts) {
      const target = join(root, path)
      const exists = existsSync(target)
      if (exists && readFileSync(target).equals(Buffer.from(content))) continue
      if (check) {
        drift.push({ check: checks[path], message: `${path}: требуется перегенерация` })
        continue
      }
      changes.push({ content, target, mode: exists ? statSync(target).mode : 0o644 })
    }
    for (const { path, check: name } of copy.extra) {
      if (check) drift.push({ check: name, message: `${path}: лишний файл` })
      else rmSync(join(root, path))
    }
    for (const { content, target, mode } of changes) {
      mkdirSync(dirname(target), { recursive: true })
      const temporaryFile = `${target}.kit-generate-${randomUUID()}.tmp`
      const fd = openSync(temporaryFile, 'wx', mode)
      try {
        try {
          writeFileSync(fd, content)
          fchmodSync(fd, mode)
        } finally {
          closeSync(fd)
        }
        renameSync(temporaryFile, target)
      } finally {
        rmSync(temporaryFile, { force: true })
      }
    }
    return { ok: drift.length === 0, code: drift.length ? 1 : 0, findings: drift }
  } catch (error) {
    return { ok: false, code: 2, findings: [...drift, { check: 'registry-schema', message: (error as Error).message }] }
  }
}
