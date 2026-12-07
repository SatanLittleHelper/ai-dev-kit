import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RegistryEntry } from '../src/types.mts'

export const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url))
export const REG = 'registry/components.json'
export const CC = '.claude-plugin/marketplace.json'
export const AG = '.agents/plugins/marketplace.json'
export const OC = 'opencode.jsonc'
export const SETUP = 'setup.sh'
export const DEPS = 'dependencies/plugins.json'

export const ANGULAR = { url: 'https://github.com/alfredoperez/angular-best-practices.git', sha: 'a'.repeat(40) }
export const NESTJS = { url: 'https://github.com/kadajett/agent-nestjs-skills.git', sha: 'b'.repeat(40) }

export function baseEntries(): RegistryEntry[] {
  return [
    { id: 'kit', kind: 'skill-plugin', source: './plugins/kit', delivery: { opencode: { skillsFrom: './plugins/kit/skills' } } },
    { id: 'quick-actions', kind: 'mod', source: './mods/quick-actions', delivery: { codex: false, opencode: { source: './mods/quick-actions-opencode' } } },
    { id: 'pr-flow', kind: 'mod', source: './mods/pr-flow', delivery: { codex: { source: './plugins/pr-flow-codex' }, opencode: false } },
    { id: 'angular-best-practices', kind: 'external-plugin', source: { ...ANGULAR } },
    { id: 'nestjs-best-practices', kind: 'external-plugin', source: { ...NESTJS }, delivery: { claude: { strict: false, skills: ['./skills/nestjs-best-practices'] } } },
    { id: 'superpowers', kind: 'external-tool', source: { marketplace: 'superpowers-marketplace', repo: 'obra/superpowers-marketplace' } },
    { id: 'plannotator', kind: 'external-tool', source: { marketplace: 'plannotator', repo: 'backnotprop/plannotator' } },
    { id: 'roadmap', kind: 'skill', source: './plugins/kit/skills/roadmap' },
    { id: 'tool:flow', kind: 'tool', source: './plugins/kit/tools/flow' },
    { id: 'rule:core', kind: 'rule', source: './rules/core.md' },
    { id: 'rule:base', kind: 'rule', source: './rules/base/' },
  ]
}

export function write(root: string, rel: string, content: string): void {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

export function readJson(root: string, rel: string): any {
  return JSON.parse(readFileSync(join(root, rel), 'utf8'))
}

export function writeRegistry(root: string, components: unknown[]): void {
  write(root, REG, `${JSON.stringify({ version: 1, components }, null, 2)}\n`)
}

export function baseArtifacts(root: string): void {
  write(root, CC, `${JSON.stringify({ name: 'ai-dev-kit', plugins: [
    { name: 'kit', source: './plugins/kit', description: 'скиллы кита — униформа канала, не сравнивается' },
    { name: 'quick-actions', source: './mods/quick-actions', description: 'кнопки' },
    { name: 'pr-flow', source: './mods/pr-flow', description: 'поток ПР' },
    { name: 'angular-best-practices', source: { source: 'url', ...ANGULAR } },
    { name: 'nestjs-best-practices', source: { source: 'url', ...NESTJS }, strict: false, skills: ['./skills/nestjs-best-practices'] },
  ] }, null, 2)}\n`)
  write(root, AG, `${JSON.stringify({ name: 'ai-dev-kit', plugins: [
    { name: 'kit', source: './plugins/kit' },
    { name: 'pr-flow', source: './plugins/pr-flow-codex' },
    { name: 'angular-best-practices', source: { source: 'url', ...ANGULAR } },
    { name: 'nestjs-best-practices', source: { source: 'url', ...NESTJS } },
  ] }, null, 2)}\n`)
  // JSONC с комментарием и хвостовой запятой — базовый формат (кейс U17); есть лишний ключ commands (не сверяется).
  write(root, OC, `{
  // скиллы кита
  "skills": ["./plugins/kit/skills"],
  "plugins": ["./mods/quick-actions-opencode"],
  "commands": ["./extra/command"],
}
`)
  write(root, SETUP, '#!/usr/bin/env bash\nBASE_PLUGINS=(kit quick-actions pr-flow)\nnode "$SUBMODULE_PATH/plugins/kit/tools/kit/cli/main.mts" install --bootstrap --agents claude\n')
  write(root, DEPS, `${JSON.stringify([
    { plugin: 'superpowers', marketplace: 'superpowers-marketplace', repo: 'obra/superpowers-marketplace' },
    { plugin: 'plannotator', marketplace: 'plannotator', repo: 'backnotprop/plannotator' },
  ], null, 2)}\n`)
}

export function baseDirs(root: string): void {
  for (const dir of ['plugins/kit/skills/roadmap', 'plugins/kit/tools/flow/cli', 'mods/quick-actions', 'mods/pr-flow', 'mods/quick-actions-opencode', 'plugins/pr-flow-codex', 'rules/base']) mkdirSync(join(root, dir), { recursive: true })
  write(root, 'plugins/kit/tools/flow/cli/main.mts', '')
  write(root, 'rules/core.md', '')
}

export function makeRepo(breakIt?: (root: string) => void): string {
  const root = mkdtempSync(join(tmpdir(), 'kit-validate-'))
  writeRegistry(root, baseEntries())
  baseArtifacts(root)
  baseDirs(root)
  breakIt?.(root)
  return root
}

export function addClaudeGhost(root: string): void {
  const doc = readJson(root, CC)
  doc.plugins.push({ name: 'ghost', source: './mods/ghost' })
  write(root, CC, JSON.stringify(doc))
}

export function removeClaudeGhost(root: string): void {
  const doc = readJson(root, CC)
  doc.plugins = doc.plugins.filter((p: any) => p.name !== 'ghost')
  write(root, CC, JSON.stringify(doc))
}
