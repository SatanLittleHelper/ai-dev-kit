import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { Check } from './types.mts'
import { codexSkill } from '../../pr-flow/src/instructions.ts'

const FORGEJO = 'plugins/kit/tools/forgejo'
const SHARED = 'plugins/kit/tools/shared'
const CORE = 'plugins/kit/tools/pr-flow/src'
const SKILL = 'plugins/pr-flow-codex/skills/pr-flow/SKILL.md'

// Плагины Claude Code и Codex не видят файлы кита, поэтому держат копии.
const forgejo = (to: string) => ({ to, check: 'parity-forgejo' as Check, from: [[`${FORGEJO}/src`, 'src/'], [`${FORGEJO}/cli`, 'cli/']] })
// forgejo в копиях импортирует shared/ через ../../shared — копия кладётся рядом с копией forgejo; каталог едет целиком.
const shared = (to: string) => ({ to, check: 'parity-forgejo' as Check, from: [[SHARED, '']] })
const core = (to: string) => ({ to, check: 'parity-pr-flow' as Check, from: [[CORE, '']] })
const GROUPS = [
  forgejo('plugins/pr-flow-codex/forgejo'),
  shared('plugins/pr-flow-codex/shared'),
  forgejo('mods/pr-flow/forgejo'),
  shared('mods/pr-flow/shared'),
  core('mods/pr-flow/hooks/shared'),
  core('plugins/pr-flow-codex/hooks/shared'),
]

function filesUnder(root: string, dir: string): string[] {
  if (!existsSync(join(root, dir))) return []
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter(item => !item.isDirectory())
    .map(item => relative(root, join(item.parentPath, item.name)).split(sep).join('/'))
}

export function pluginCopies(root: string) {
  const files = new Map<string, { content: string; check: Check }>()
  const extra: { path: string; check: Check }[] = []
  for (const { to, check, from } of GROUPS) {
    const sources = from.flatMap(([dir, prefix]) => filesUnder(root, dir).map(path => [path, `${to}/${prefix}${path.slice(dir.length + 1)}`]))
    // Без источника копию не трогаем: иначе генерация удалила бы её целиком.
    if (!sources.length) {
      if (filesUnder(root, to).length) throw new Error(`${from[0][0]}: нет источника для копии ${to}`)
      continue
    }
    for (const [source, target] of sources) files.set(target, { content: readFileSync(join(root, source), 'utf8'), check })
    extra.push(...filesUnder(root, to).filter(path => !files.has(path)).map(path => ({ path, check })))
  }
  // SKILL.md Codex собирается из того же шаблона, что и инструкции остальных агентов.
  if (filesUnder(root, CORE).length) files.set(SKILL, { content: codexSkill(), check: 'parity-pr-flow' })
  return { files, extra }
}
