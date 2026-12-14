import { existsSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { Check } from './types.mts'
import { codexSkill } from '../../pr-flow/src/instructions.ts'

const CORE = 'plugins/kit/tools/pr-flow/src'
const SKILL = 'plugins/kit/skills/pr-flow/SKILL.md'
const SKILL_DIR = 'plugins/kit/skills/pr-flow'

function filesUnder(root: string, dir: string): string[] {
  if (!existsSync(join(root, dir))) return []
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter(item => !item.isDirectory())
    .map(item => relative(root, join(item.parentPath, item.name)).split(sep).join('/'))
}

// Единственная генерируемая копия: SKILL.md навыка Codex собирается из шаблона pr-flow/src/instructions.ts.
export function pluginCopies(root: string) {
  const files = new Map<string, { content: string; check: Check }>()
  if (filesUnder(root, CORE).length) files.set(SKILL, { content: codexSkill(), check: 'parity-pr-flow' })   // цель применима, только если в дереве есть ядро PR-flow (минимальные песочницы тестов его не копируют)
  const extra = filesUnder(root, SKILL_DIR).filter(path => path !== SKILL).map(path => ({ path, check: 'parity-pr-flow' as Check }))
  return { files, extra }
}
