import type { Adapter } from '../adapter.mts'
import { stripJsonc } from '../jsonc.mts'
import type { RegistryEntry } from '../types.mts'
import { projectOpenCode } from '../project.mts'
import { agentsMd } from './agents-md.mts'
import { edited, KIT_PATH, parseJson, type AdapterOptions } from './shared.mts'

const CONFIG = 'opencode.jsonc'

// Те же тексты, что в mods/merge-opencode-config.js; расхождение ловит тест паритета.
const COMMANDS = {
  'pr-dashboard': {
    description: 'Дашборд открытых PR (скилл kit:forgejo-pr-dashboard)',
    template: 'Вызови скилл `forgejo-pr-dashboard` и покажи дашборд открытых PR текущего проекта. Если ID не найден — пробуй `kit:forgejo-pr-dashboard`.\n\n$ARGUMENTS',
  },
  roadmap: {
    description: 'Роадмап: status и следующий чекпоинт (скилл kit:roadmap)',
    template: 'Вызови скилл `roadmap`: покажи `status` и предложи следующий готовый чекпоинт. Если ID не найден — пробуй `kit:roadmap`.\n\n$ARGUMENTS',
  },
}

export function parseOpenCodeConfig(text: string | undefined): Record<string, any> {
  if (!text?.trim()) return {}
  let json: string
  try {
    json = stripJsonc(text)
    // Одни комментарии нельзя принять за пустой конфиг: запись их сотрёт.
    if (!json.trim()) throw new Error('в файле нет JSON-объекта')
  } catch (error) {
    throw new Error(`${CONFIG}: ${(error as Error).message}`)
  }
  return parseJson(CONFIG, json)
}

export function projectOpenCodeConfig(
  entries: readonly RegistryEntry[], existing: Readonly<Record<string, string>>, kitPath = KIT_PATH,
) {
  const config = parseOpenCodeConfig(existing[CONFIG])
  const addMissing = (key: 'skills' | 'plugins', sources: readonly string[]) => {
    config[key] = Array.isArray(config[key]) ? config[key] : []
    for (const source of sources) {
      const path = `./${kitPath}/${source.slice(2)}`
      if (!config[key].some((item: any) => (typeof item === 'string' ? item : item?.package) === path)) config[key].push(path)
    }
  }
  const { skills, plugins } = projectOpenCode(entries)
  return edited(existing, CONFIG, config, () => {
    config.$schema ||= 'https://opencode.ai/config.json'
    addMissing('skills', skills)
    config.commands = config.commands && typeof config.commands === 'object' ? config.commands : {}
    for (const [name, command] of Object.entries(COMMANDS)) {
      if (!(name in config.commands)) config.commands[name] = command
    }
    addMissing('plugins', plugins)
  })
}

export function createOpenCodeAdapter({ kitPath = KIT_PATH }: AdapterOptions = {}): Adapter {
  return {
    id: 'opencode',
    project(entries, existing) {
      return [
        ...projectOpenCodeConfig(entries, existing, kitPath),
        ...agentsMd(entries, existing, kitPath),
      ]
    },
  }
}
