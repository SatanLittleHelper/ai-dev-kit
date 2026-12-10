// Загрузчик dev-conventions: читает .claude/dev-conventions.json проекта и
// deep-merge поверх него локальный оверрайд .claude/dev-conventions.local.json
// (личный слой, всегда побеждает по ключам рекурсивно; массивы заменяются целиком).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deepMerge, isObject } from '../../shared/merge-config.mts'
import { SidecarError } from './common.mts'

export const PROJECT_CONFIG_FILE = join('.claude', 'dev-conventions.json')
export const LOCAL_CONFIG_FILE = join('.claude', 'dev-conventions.local.json')

export interface DevConventions { config: Record<string, unknown>; projectPath: string; localPath: string; localExists: boolean }

function readJson(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {}
  let json: unknown
  try { json = JSON.parse(readFileSync(file, 'utf8')) }
  catch (err) { throw new SidecarError(`${file} is malformed: ${(err as Error).message}`) }
  if (!isObject(json)) throw new SidecarError(`${file} must contain a JSON object`)
  return json
}

export function loadDevConventions(cwd: string): DevConventions {
  const projectPath = join(cwd, PROJECT_CONFIG_FILE)
  const localPath = join(cwd, LOCAL_CONFIG_FILE)
  return {
    config: deepMerge(readJson(projectPath), readJson(localPath)),
    projectPath, localPath, localExists: existsSync(localPath),
  }
}

export function section(conv: DevConventions, key: string): Record<string, unknown> {
  const value = conv.config[key]
  return isObject(value) ? value : {}
}
