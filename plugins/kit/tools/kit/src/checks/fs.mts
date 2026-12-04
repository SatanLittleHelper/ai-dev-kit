import { isObject, nameOf, type Finding, type RegistryEntry } from '../types.mts'

type RulePath = { path: string; isDir: boolean }
type Inventory = { skills: string[]; tools: string[]; rules: RulePath[] }

export function localPathsOf(entry: RegistryEntry): string[] {
  const paths: string[] = []
  if (typeof entry.source === 'string' && entry.source.startsWith('./')) paths.push(entry.source)
  for (const value of Object.values(entry.delivery ?? {})) {
    if (!isObject(value)) continue
    if (typeof value.source === 'string') paths.push(value.source)
    if (typeof value.skillsFrom === 'string') paths.push(value.skillsFrom)
  }
  return paths
}

export function checkPaths(entries: RegistryEntry[], exists: (rel: string) => boolean): Finding[] {
  const findings: Finding[] = []
  for (const entry of entries) {
    for (const path of localPathsOf(entry)) {
      if (!exists(path)) findings.push({ check: 'fs-paths', message: `запись «${entry.id}»: путь ${path} не найден в репозитории`, actual: path })
    }
  }
  return findings
}

function ruleLabel({ path, isDir }: RulePath): string {
  const name = path.slice('./rules/'.length)
  return isDir ? `rule «${name}»: каталог ${path}/` : `rule «${name.replace(/\.md$/, '')}»: файл ${path}`
}

export function checkInventory(entries: RegistryEntry[], listing: Inventory): Finding[] {
  const findings: Finding[] = []
  const expectedRules = new Map<string, RulePath>()
  const expectedSkills = new Set<string>()
  const expectedTools = new Set<string>()
  const skills = new Set(listing.skills)
  const tools = new Set(listing.tools)
  const rules = new Map(listing.rules.map(rule => [rule.path, rule]))

  for (const { id, kind, source } of entries) {
    if (kind !== 'skill' && kind !== 'tool' && kind !== 'rule') continue
    const name = kind === 'skill' ? id : id.slice(kind.length + 1)
    const directory = kind === 'rule' ? `./rules/${name}` : `./plugins/kit/${kind}s/${name}`
    const forms = kind === 'rule' ? [`${directory}.md`, directory, `${directory}/`] : [directory]
    const matchingSource = typeof source === 'string' && forms.includes(source)

    if (!matchingSource) {
      findings.push({
        check: 'fs-inventory',
        message: `запись «${id}»: source ${nameOf(source)} не является путём класса ${kind} (${forms.join(' или ')})`,
        expected: forms.join(' | '),
      })
    }

    if (kind === 'rule') {
      if (!matchingSource) continue
      const path = source.replace(/\/$/, '')
      const rule = { path, isDir: path === directory }
      expectedRules.set(path, rule)
      if (rules.get(path)?.isDir !== rule.isDir) {
        findings.push({ check: 'fs-inventory', message: `${ruleLabel(rule)} есть в реестре, нет в репозитории`, expected: path })
      }
    } else {
      const expected = kind === 'skill' ? expectedSkills : expectedTools
      const actual = kind === 'skill' ? skills : tools
      expected.add(name)
      if (!actual.has(name)) {
        findings.push({ check: 'fs-inventory', message: `${kind} «${name}» есть в реестре, нет в репозитории`, expected: name })
      }
    }
  }

  for (const path of [...rules.keys()].sort()) {
    const rule = rules.get(path)
    if (rule && expectedRules.get(path)?.isDir !== rule.isDir) {
      findings.push({ check: 'fs-inventory', message: `${ruleLabel(rule)} есть в репозитории, реестр его не выводит`, actual: path })
    }
  }
  for (const [kind, actual, expected] of [['skill', skills, expectedSkills], ['tool', tools, expectedTools]] as const) {
    for (const name of [...actual].sort()) {
      if (!expected.has(name)) {
        findings.push({ check: 'fs-inventory', message: `${kind} «${name}» есть в репозитории, нет в реестре`, actual: name })
      }
    }
  }
  return findings
}
