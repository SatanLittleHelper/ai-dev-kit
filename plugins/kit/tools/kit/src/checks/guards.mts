import { channelSource } from '../project.mts'
import { AGENTS, isObject, type Agent, type Finding, type RegistryEntry } from '../types.mts'

// Таблица registry/guards.json: в отличие от components.json здесь ни один агент не получается «по умолчанию».
export function checkGuards(
  entries: readonly RegistryEntry[],
  doc: unknown,
  exists: (path: string) => boolean,
  hooks: Readonly<Record<'claude' | 'codex', readonly string[]>>,
  declared: (agent: 'claude' | 'codex') => boolean = () => true,
): Finding[] {
  const findings: Finding[] = []
  const report = (message: string, channel?: Agent) => findings.push({ check: 'guards', message, channel })
  const guards = isObject(doc) && Array.isArray(doc.guards) ? doc.guards : undefined
  if (!guards?.length) {
    report('registry/guards.json: ожидался объект с непустым массивом guards')
    return findings
  }

  const modSource = (id: unknown, agent: Agent): unknown => {
    const entry = entries.find(item => item.id === id && (item.kind === 'mod' || item.kind === 'skill-plugin'))
    return entry && channelSource(entry, agent)
  }
  const listed: Record<string, Set<string>> = { claude: new Set(), codex: new Set(), opencode: new Set() }

  for (const guard of guards) {
    const id = isObject(guard) ? String(guard.id) : '?'
    const agents = isObject(guard) && isObject(guard.agents) ? guard.agents : {}
    for (const agent of AGENTS) {
      const impl = agents[agent]
      const where = `защита «${id}», агент ${agent}`
      if (!isObject(impl)) {
        report(`${where}: не указана реализация или отказ с причиной`, agent)
      } else if ('unsupported' in impl) {
        if (typeof impl.unsupported !== 'string' || !impl.unsupported.trim()) report(`${where}: у отказа нет причины`, agent)
      } else if (typeof impl.hook === 'string') {
        const name = impl.hook.split('/').at(-1) as string
        listed[agent].add(name)
        if (!exists(impl.hook)) report(`${where}: нет файла ${impl.hook}`, agent)
        if (agent === 'opencode' || !hooks[agent].includes(name)) report(`${where}: адаптер не подключает хук ${name}`, agent)
      } else if (typeof impl.core === 'string') {
        if (!exists(impl.core)) report(`${where}: нет файла ${impl.core}`, agent)
        if (modSource(impl.mod, agent) === undefined) report(`${where}: мод «${String(impl.mod)}» этому агенту не доставляется`, agent)
        if (impl.mod === 'kit' && agent !== 'opencode' && !declared(agent)) {
          report(`${where}: нет декларации хука PR-flow в kit для этого агента`, agent)
        }
      } else if (typeof impl.plugin === 'string' && agent === 'opencode') {
        const source = modSource(impl.plugin, agent)
        if (typeof source !== 'string' || !exists(source)) {
          report(`${where}: плагин «${impl.plugin}» не доставляется`, agent)
        }
      } else {
        report(`${where}: неизвестный вид реализации`, agent)
      }
    }
  }
  for (const agent of ['claude', 'codex'] as const) {
    for (const name of hooks[agent]) {
      if (!listed[agent].has(name)) report(`хук ${name}, который подключает адаптер ${agent}, нет в таблице защит`, agent)
    }
  }
  return findings
}
