import type { Artifact } from '../adapter.mts'
import { ruleImports } from '../generate.mts'
import type { RegistryEntry } from '../types.mts'
import { changed } from './shared.mts'

const PATH = 'AGENTS.md'
export const START = '<!-- ai-dev-kit:rules:start (auto-generated, do not edit — regenerate via .claude/ai-dev-kit/rules/build-agents-md.sh) -->'
export const END = '<!-- ai-dev-kit:rules:end -->'

function block(entries: readonly Readonly<RegistryEntry>[], existing: Readonly<Record<string, string>>, kitPath: string): string {
  const parts = [...ruleImports(entries), 'codex.md'].map(rel => {
    const path = `${kitPath}/rules/${rel}`
    const content = existing[path]
    if (content === undefined) throw new Error(`${path}: файл правила не передан адаптеру`)
    return `${content}\n`
  })
  return `${START}\n\n${parts.join('')}${END}\n`
}

// Повторяет вставку и замену блока из rules/build-agents-md.sh.
function merge(current: string | undefined, next: string): string {
  if (current === undefined) return next
  if (!current.includes(START)) return `${current}\n${next}`
  const out: string[] = []
  let skipping = false
  for (const line of current.replace(/\n$/, '').split('\n')) {
    if (line === START) {
      out.push(next.replace(/\n$/, ''))
      skipping = true
    } else if (skipping) {
      skipping = line !== END
    } else {
      out.push(line)
    }
  }
  if (skipping) throw new Error(`${PATH}: нет закрывающего маркера блока кита`)
  return `${out.join('\n')}\n`
}

export function agentsMd(
  entries: readonly Readonly<RegistryEntry>[],
  existing: Readonly<Record<string, string>>,
  kitPath: string,
): Artifact[] {
  return changed(existing, PATH, merge(existing[PATH], block(entries, existing, kitPath)))
}
