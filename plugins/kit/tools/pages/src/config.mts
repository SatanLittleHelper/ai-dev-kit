import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deepMerge, isObject, type ConfigObject } from '../../shared/merge-config.mts'
import { CliError } from './errors.mts'

export interface PagesConfig {
  baseUrl?: string
  maxBytes?: number
  autoExclude: boolean
}

function readJson(cwd: string, name: string): ConfigObject {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(cwd, '.claude', name), 'utf8'))
    return isObject(parsed) ? parsed : {}
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return {}
    throw new CliError(`.claude/${name}: невалидный JSON`, 'config', 2)
  }
}

export function loadConfig(cwd: string): PagesConfig {
  const merged = deepMerge(readJson(cwd, 'dev-conventions.json'), readJson(cwd, 'dev-conventions.local.json'))
  const pages = isObject(merged.pages) ? merged.pages : {}
  const confluence = isObject(pages.confluence) ? pages.confluence : {}
  const baseUrl = typeof confluence.baseUrl === 'string' && confluence.baseUrl.trim() ? confluence.baseUrl.trim() : undefined
  if (baseUrl) {
    try {
      new URL(baseUrl)
    } catch {
      throw new CliError(`pages.confluence.baseUrl «${baseUrl}» не похож на адрес`, 'config', 2)
    }
  }
  return {
    baseUrl,
    maxBytes: typeof pages.maxBytes === 'number' ? pages.maxBytes : undefined,
    autoExclude: pages.autoExclude !== false,
  }
}
