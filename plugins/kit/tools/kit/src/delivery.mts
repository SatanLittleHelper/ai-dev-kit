import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { declaredHookProblems, isFile } from './hooks-declaration.mts'
import { isObject } from './types.mts'

export type Instance = { dir: string } | { absent: true } | { unknown: string }
export type Delivery = { state: 'complete' | 'incomplete' | 'absent' | 'unknown'; complete: boolean; missing: string[] }
type Agent = 'claude' | 'codex'

const STATIC: Record<Agent, string[]> = {
  claude: ['.claude-plugin/plugin.json', 'hooks/hooks.json'],
  codex: ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json', 'hooks/codex-hooks.json', 'hooks/validate.sh', 'skills/pr-flow/SKILL.md'],
}
const ENTRIES: Record<Agent, string[]> = {
  claude: ['hooks/register.ts', 'hooks/forgejo.mts'],
  codex: ['hooks/codex.mts', 'hooks/cli.mts', 'hooks/forgejo.mts'],
}
const IMPORT = /(?:^\s*(?:import|export)[ \t]+(?!type\b)(?:[\w*{},\s]+?\s+from\s*)?|\bimport\s*\(\s*)(['"])(\.[^'"\n]+)\1/gm
const outside = (path: string) => path === '..' || path.startsWith(`..${sep}`)

const isDirectory = (path: string): boolean => { try { return statSync(path).isDirectory() } catch { return false } }

// Замыкание относительных импортов от точек входа; импорт за пределы плагина и отсутствующий файл — недостающее.
function closure(dir: string, entries: string[]): string[] {
  const seen = new Set<string>()
  const missing: string[] = []
  const root = isDirectory(dir) ? realpathSync(dir) : dir
  const queue = [...entries]
  while (queue.length) {
    const rel = queue.pop()!
    if (seen.has(rel)) continue
    seen.add(rel)
    const path = join(dir, rel)
    if (!isFile(path)) { missing.push(rel); continue }
    try {
      if (outside(relative(root, realpathSync(path)))) {
        missing.push(`${rel}: ссылка выходит за пределы плагина`)
        continue
      }
      if (!/\.(ts|mts)$/.test(rel)) continue
      for (const [, , spec] of readFileSync(path, 'utf8').matchAll(IMPORT)) {
        const next = relative(dir, resolve(dirname(path), spec))
        if (outside(next)) missing.push(`${rel}: ${spec} выходит за пределы плагина`)
        else queue.push(next)
      }
    } catch {
      missing.push(rel)
    }
  }
  return missing
}

export function checkDelivery(agent: Agent, instance: Instance): Delivery {
  if ('absent' in instance) return { state: 'absent', complete: false, missing: ['kit не установлен'] }
  if ('unknown' in instance) return { state: 'unknown', complete: false, missing: [`экземпляр kit не определён: ${instance.unknown}`] }
  const dir = instance.dir
  const missing = [...STATIC[agent].filter(path => !isFile(join(dir, path))), ...closure(dir, ENTRIES[agent])]
  missing.push(...declaredHookProblems(agent, dir))
  const unique = [...new Set(missing)]
  return { state: unique.length ? 'incomplete' : 'complete', complete: unique.length === 0, missing: unique }
}

// Экземпляр Claude Code: привязанный к этому проекту или пользовательский; неоднозначность и неожиданный формат — «не определён».
export function claudeInstance(listing: unknown, root: string): Instance {
  if (!Array.isArray(listing) || !listing.every(item => isObject(item) && typeof item.id === 'string' && typeof item.scope === 'string')) {
    return { unknown: 'неожиданный формат вывода claude plugin list' }
  }
  const own = listing.filter(item => item.id === 'kit@ai-dev-kit')
  const same = (item: Record<string, unknown>) => typeof item.projectPath === 'string' && existsSync(item.projectPath) && realpathSync(item.projectPath) === realpathSync(root)
  const projectLevel = own.filter(item => ['project', 'local'].includes(String(item.scope)) && same(item))
  const pool = projectLevel.length ? projectLevel : own.filter(item => item.scope === 'user')
  if (!pool.length) return { absent: true }
  const paths = [...new Set(pool.map(item => item.installPath))]
  return paths.length === 1 && typeof paths[0] === 'string' && paths[0] ? { dir: paths[0] } : { unknown: 'каталог установки kit не однозначен' }
}

// TODO: выбирать каталог Codex после подтверждения связи листинга с кешем (E7).
export function codexInstance(_codexHome: string, _listing: unknown): Instance {
  return { unknown: 'связь листинга Codex с каталогом кеша не подтверждена' }
}
