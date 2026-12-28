import { existsSync, globSync, readFileSync } from 'node:fs'
import { join, matchesGlob } from 'node:path'
import { deepMerge, type ConfigObject } from '../../shared/merge-config.mts'

export interface SmokeConfig {
  specs: string[]
  exclude?: string[]
}

export interface SmokeResult {
  unmatched: string[]
  untagged: string[]
}

const CONFIG_FILES = ['.claude/dev-conventions.json', '.claude/dev-conventions.local.json']
const SMOKE_TAG = /\btag:\s*(?:\[[^\]]*)?['"`]@smoke\b/

export function readSmokeConfig(cwd: string): SmokeConfig | null {
  const merged = CONFIG_FILES.map(file => join(cwd, file))
    .filter(path => existsSync(path))
    .reduce<ConfigObject>((config, path) => deepMerge(config, JSON.parse(readFileSync(path, 'utf8'))), {})
  const testing = merged.testing as { smoke?: SmokeConfig } | undefined

  return testing?.smoke ?? null
}

export function checkSmokeTags(cwd: string, { specs, exclude = [] }: SmokeConfig): SmokeResult {
  const unmatched: string[] = []
  const untagged: string[] = []

  for (const pattern of specs) {
    const files = globSync(pattern, { cwd }).filter(file => !exclude.some(skipped => matchesGlob(file, skipped)))

    if (files.length === 0) {
      unmatched.push(pattern)
    }

    untagged.push(...files.filter(file => !SMOKE_TAG.test(readFileSync(join(cwd, file), 'utf8'))))
  }

  return { unmatched, untagged: untagged.sort() }
}
