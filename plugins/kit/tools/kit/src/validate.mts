import { renderRuleImports } from './generate.mts'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { checkInventory, checkPaths } from './checks/fs.mts'
import { sessionHooks } from './adapters/shared.mts'
import { channelSource } from './project.mts'
import { declaredHookProblems } from './hooks-declaration.mts'
import { checkGuards } from './checks/guards.mts'
import { checkDependencies, checkSetup, parseBasePlugins } from './checks/installers.mts'
import { checkClaude, checkCodex, checkOpenCode } from './checks/parity.mts'
import { stripJsonc } from './jsonc.mts'
import { checkSchema, loadRegistry } from './registry.mts'
import { isObject, type Check, type Finding, type RegistryEntry, type Report } from './types.mts'

const ABSENT = new Set(['ENOENT', 'ENOTDIR'])

function readArtifact({ root, path, check }: { root: string; path: string; check: Check }): { value: string } | { error: Finding } {
  try {
    return { value: readFileSync(join(root, path), 'utf8') }
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    const reason = err.code === 'ENOENT' ? 'не найден' : `не читается: ${err.message}`
    return { error: { check, message: `${path} ${reason}` } }
  }
}

function readDocument({ root, path, check, transform }: {
  root: string
  path: string
  check: Check
  transform?: (text: string) => string
}): { value: unknown } | { error: Finding } {
  const file = readArtifact({ root, path, check })
  if ('error' in file) return file

  try {
    return { value: JSON.parse(transform ? transform(file.value) : file.value) }
  } catch (error) {
    return { error: { check, message: `${path} не разбирается: ${(error as Error).message}` } }
  }
}

function isObjectArray(value: unknown): value is Array<Record<string, unknown>> {
  return Array.isArray(value) && value.every(isObject)
}

function readManifest(root: string, path: string, check: Check): { value: Array<Record<string, unknown>> } | { error: Finding } {
  const document = readDocument({ root, path, check })
  if ('error' in document) return document

  const doc = document.value
  if (!isObject(doc) || !isObjectArray(doc.plugins)) {
    return { error: { check, message: `${path}: ожидался объект с массивом plugins из объектов` } }
  }
  return { value: doc.plugins }
}

class EnvError extends Error {
  constructor(path: string, reason: string) {
    super(`${path}: ${reason}`)
  }
}

function readDirEntries(path: string): string[] {
  try {
    return readdirSync(path)
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    if (ABSENT.has(err.code ?? '')) return []
    throw new EnvError(path, err.message)
  }
}

function inspectPath(path: string, rootReal: string) {
  try {
    const stat = statSync(path)
    const fromRoot = relative(rootReal, realpathSync(path))
    if (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith(`..${sep}`)) return undefined
    return stat
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    if (ABSENT.has(err.code ?? '')) return undefined
    throw new EnvError(path, err.message)
  }
}

function resolveRoot(root: string): string {
  try {
    return realpathSync(root)
  } catch (error) {
    throw new EnvError(root, (error as Error).message)
  }
}

function checkFileSystem(root: string, entries: RegistryEntry[], findings: Finding[]): void {
  const rootReal = resolveRoot(root)
  const paths = checkPaths(entries, rel => inspectPath(join(root, rel), rootReal) !== undefined)
  findings.push(...paths)

  const skills = join(root, 'plugins/kit/skills')
  const tools = join(root, 'plugins/kit/tools')
  const rules = join(root, 'rules')
  findings.push(...checkInventory(entries, {
    skills: readDirEntries(skills).filter(name => inspectPath(join(skills, name), rootReal)?.isDirectory()),
    tools: readDirEntries(tools).filter(name =>
      inspectPath(join(tools, name), rootReal)?.isDirectory()
      && inspectPath(join(tools, name, 'cli/main.mts'), rootReal)?.isFile()),
    rules: readDirEntries(rules).flatMap(name => {
      if (name === 'hooks') return []
      const stat = inspectPath(join(rules, name), rootReal)
      if (!stat || !(stat.isDirectory() || (stat.isFile() && name.endsWith('.md')))) return []
      return [{ path: `./rules/${name}`, isDir: stat.isDirectory() }]
    }),
  }))
}

export function validate(root: string): Report {
  const loaded = loadRegistry(root)
  if (!loaded.ok) return { ok: false, code: 2, findings: [{ check: 'registry-schema', message: loaded.message }] }
  const findings = checkSchema(loaded.entries)
  if (findings.length) return { ok: false, code: 2, findings }
  const entries = loaded.entries as RegistryEntry[]
  const stop = (error: Finding): Report => ({ ok: false, code: 2, findings: [...findings, error] })

  const claude = readManifest(root, '.claude-plugin/marketplace.json', 'parity-claude')
  if ('error' in claude) return stop(claude.error)
  findings.push(...checkClaude(entries, claude.value))

  const codex = readManifest(root, '.agents/plugins/marketplace.json', 'parity-codex')
  if ('error' in codex) return stop(codex.error)
  findings.push(...checkCodex(entries, codex.value))

  const openCode = readDocument({ root, path: 'opencode.jsonc', check: 'parity-opencode', transform: stripJsonc })
  if ('error' in openCode) return stop(openCode.error)
  if (!isObject(openCode.value)) return stop({ check: 'parity-opencode', message: 'opencode.jsonc: ожидался объект' })
  findings.push(...checkOpenCode(entries, { skills: openCode.value.skills, plugins: openCode.value.plugins }))

  try {
    checkFileSystem(root, entries, findings)
  } catch (error) {
    if (!(error instanceof EnvError)) throw error
    return stop({ check: 'fs-inventory', message: `ошибка чтения файловой системы ${error.message}` })
  }

  const setup = readArtifact({ root, path: 'setup.sh', check: 'parity-setup' })
  if ('error' in setup) return stop(setup.error)
  const base = parseBasePlugins(setup.value)
  if ('error' in base) return stop({ check: 'parity-setup', message: base.error })
  findings.push(...checkSetup(entries, base.plugins))

  if (entries.some(entry => entry.id === 'rule:RULES' && entry.imports !== undefined)) {
    const path = 'rules/RULES.md'
    const rules = readArtifact({ root, path, check: 'parity-rules' })
    if ('error' in rules) return stop(rules.error)
    try {
      if (renderRuleImports(entries, rules.value) !== rules.value) {
        findings.push({ check: 'parity-rules', message: `${path}: порядок импортов расходится с реестром` })
      }
    } catch (error) {
      return stop({ check: 'parity-rules', message: (error as Error).message })
    }
  }

  const dependencies = readDocument({ root, path: 'dependencies/plugins.json', check: 'parity-dependencies' })
  if ('error' in dependencies) return stop(dependencies.error)
  if (!isObjectArray(dependencies.value)) {
    return stop({ check: 'parity-dependencies', message: 'dependencies/plugins.json: ожидался массив объектов' })
  }
  findings.push(...checkDependencies(entries, dependencies.value))

  // Репозиторий с хуками обязан иметь таблицу: иначе её удаление прошло бы незамеченным.
  const has = (path: string) => existsSync(join(root, path))
  if (has('registry/guards.json') || has('rules/hooks')) {
    const guards = readDocument({ root, path: 'registry/guards.json', check: 'guards' })
    if ('error' in guards) return stop(guards.error)
    const kit = entries.find(item => item.id === 'kit')
    const declaredHooks = (agent: 'claude' | 'codex'): boolean => {
      const source = kit && channelSource(kit, agent)
      return typeof source === 'string' && declaredHookProblems(agent, join(root, source)).length === 0
    }
    findings.push(...checkGuards(entries, guards.value, has, {
      claude: sessionHooks('claude').map(hook => hook.marker),
      codex: sessionHooks('codex').map(hook => hook.marker),
    }, declaredHooks))
  }

  return { ok: findings.length === 0, code: findings.length ? 1 : 0, findings }
}
