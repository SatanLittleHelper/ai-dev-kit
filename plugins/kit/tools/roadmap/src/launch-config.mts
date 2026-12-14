import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deepMerge, isObject } from '../../shared/merge-config.mts'
import type { ConfigObject } from '../../shared/merge-config.mts'

export interface LaunchConfig { agent?: string }

const FILES = ['.claude/dev-conventions.json', '.claude/dev-conventions.local.json']

function readJson(file: string): ConfigObject {
  if (!existsSync(file)) return {}
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
  return isObject(value) ? value : {}
}

export function readLaunchConfig(root: string): LaunchConfig {
  const merged = FILES.map(file => readJson(join(root, file))).reduce((base, over) => deepMerge(base, over), {})
  const launch = isObject(merged.launch) ? merged.launch : {}
  return typeof launch.agent === 'string' && launch.agent ? { agent: launch.agent } : {}
}
