import { projectBasePlugins, projectClaudeMarketplace, projectCodexMarketplace, projectOpenCode } from './project.mts'
import { isObject, type RegistryEntry } from './types.mts'

export const claudeManifest = '.claude-plugin/marketplace.json'
export const codexManifest = '.agents/plugins/marketplace.json'

function sourceForManifest(source: unknown): unknown {
  if (!isObject(source) || typeof source.url !== 'string') return source
  return { source: 'url', url: source.url, sha: source.sha }
}

export function renderManifests(entries: RegistryEntry[]): Map<string, string> {
  const descriptions = new Map(entries.map(entry => [entry.id, entry.description]))
  const claude = {
    name: 'ai-dev-kit',
    description: 'Personal dev conventions and mods',
    owner: { name: 'Aleksandr Fenin' },
    plugins: projectClaudeMarketplace(entries).map(plugin => {
      const description = descriptions.get(plugin.name)
      return {
        ...plugin,
        source: sourceForManifest(plugin.source),
        ...(typeof description === 'string' ? { description } : {}),
      }
    }),
  }
  const codex = {
    name: 'ai-dev-kit',
    plugins: projectCodexMarketplace(entries).map(plugin => ({
      ...plugin,
      source: sourceForManifest(plugin.source),
      policy: { installation: 'AVAILABLE', authentication: 'ON_USE' },
      category: 'developer-tools',
    })),
  }
  const codexText = JSON.stringify(codex, null, 2).replace(
    /"policy": \{\n        "installation": "AVAILABLE",\n        "authentication": "ON_USE"\n      \}/g,
    '"policy": { "installation": "AVAILABLE", "authentication": "ON_USE" }',
  )
  return new Map([[claudeManifest, JSON.stringify(claude, null, 2) + '\n'], [codexManifest, codexText + '\n']])
}

export function renderBasePlugins(entries: RegistryEntry[], setup: string): string {
  const plugins = projectBasePlugins(entries)
  if (plugins.some(name => !/^[A-Za-z0-9._-]+$/.test(name))) {
    throw new Error('setup.sh: имя базового плагина нельзя записать в BASE_PLUGINS')
  }
  const declaration = /^BASE_PLUGINS=.*$/gm
  if ([...setup.matchAll(declaration)].length !== 1) {
    throw new Error('setup.sh: ожидалось одно присваивание BASE_PLUGINS')
  }
  return setup.replace(declaration, () => `BASE_PLUGINS=(${plugins.join(' ')})`)
}

export function renderOpenCodeSkills(entries: RegistryEntry[], config: string): string {
  const block = /^  \/\/ kit:skills:start\r?\n[\s\S]*?^  \/\/ kit:skills:end$/gm
  if ([...config.matchAll(block)].length !== 1) {
    throw new Error('opencode.jsonc: ожидался один блок kit:skills')
  }
  const skills = JSON.stringify(projectOpenCode(entries).skills, null, 2).replace(/\n/g, '\n  ')
  return config.replace(block, () => `  // kit:skills:start\n  "skills": ${skills},\n  // kit:skills:end`)
}

export function ruleImports(entries: readonly RegistryEntry[]): string[] {
  const imports = entries.find(entry => entry.id === 'rule:RULES')?.imports
  if (!Array.isArray(imports) || imports.some(path =>
    typeof path !== 'string' || !/^(?:[\w-]+\/)*[\w-]+\.md$/.test(path))) {
    throw new Error('В реестре ожидается список относительных путей rule:RULES.imports')
  }
  return imports
}

export function renderRuleImports(entries: RegistryEntry[], rules: string): string {
  const imports = ruleImports(entries)
  const block = /^<!-- kit:imports:start -->\r?\n[\s\S]*?^<!-- kit:imports:end -->$/gm
  if ([...rules.matchAll(block)].length !== 1) {
    throw new Error('rules/RULES.md: ожидался один блок kit:imports')
  }
  return rules.replace(block, () => [
    '<!-- kit:imports:start -->',
    ...imports.map(path => `@${path}`),
    '<!-- kit:imports:end -->',
  ].join('\n'))
}
