import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { claudeImport } from '../adapters/claude.mts'
import { KIT_PATH, MARKETPLACE, sessionHooks } from '../adapters/shared.mts'
import { claudeInstance, codexInstance } from '../delivery.mts'
import { LEGACY } from '../migrate-pr-flow.mts'
import { claudePlugins, codexPlugins } from '../update-config.mts'
import { prFlowChecks } from './pr-flow.mts'
import { overrideOf } from '../project.mts'
import { isObject, type Agent } from '../types.mts'
import { script } from './fix.mts'
import { check, type DoctorCheck } from './report.mts'
import { canInstallCodexPlugin, configuredPaths, hookCommands, type Context, type WrittenState } from './written.mts'

type Listing = { installed: Set<string>; doc: unknown } | { reason: string }

const TIMEOUT = 5_000

const LISTS = {
  claude: {
    args: ['plugin', 'list', '--json'],
    ids(doc: unknown, root: string): string[] | undefined {
      // Гейт мягкий (форма записей), отбор строгий (известные scope): незнакомый scope
      // (например session) игнорируется, а не обесценивает весь список.
      if (!Array.isArray(doc) || !doc.every(item => isObject(item) && typeof item.id === 'string' && item.id.length > 0
        && typeof item.scope === 'string')) return undefined
      return doc
        .filter(item => item.scope === 'user'
          || (['project', 'local'].includes(item.scope) && typeof item.projectPath === 'string'
            && existsSync(item.projectPath) && realpathSync(item.projectPath) === root))
        .map(item => item.id)
    },
  },
  codex: {
    // Без фильтра команда опрашивает удалённые marketplace и зависает на минуты.
    args: ['plugin', 'list', '--marketplace', MARKETPLACE, '--json'],
    ids(doc: unknown): string[] | undefined {
      if (!isObject(doc) || !Array.isArray(doc.installed)) return undefined
      if (!doc.installed.every(item => isObject(item) && typeof item.pluginId === 'string'
        && item.pluginId.length > 0 && typeof item.installed === 'boolean')) return undefined
      // Подтверждаем присутствие, а не enabled: включение — ответственность written-слоя.
      return doc.installed.filter(item => item.installed === true).map(item => item.pluginId)
    },
  },
}

function list(agent: 'claude' | 'codex', { root, runner }: Context): Listing {
  if (!runner.has(agent)) return { reason: `CLI ${agent} не найден` }
  const { args, ids } = LISTS[agent]
  const command = `${agent} ${args.join(' ')}`
  const r = runner.run(agent, args, root, { timeout: TIMEOUT, readOnly: true })
  if (r.code !== 0) return { reason: `${command}: код ${r.code} ${r.stderr.trim()}` }
  try {
    const doc: unknown = JSON.parse(r.stdout)
    const found = ids(doc, root)
    if (found) return { installed: new Set(found), doc }
  } catch {}
  return { reason: `${command}: неожиданный формат вывода` }
}

function prFlow(agent: 'claude' | 'codex', root: string, listing: Listing): DoctorCheck[] {
  let states: Record<string, unknown>
  try { states = agent === 'claude' ? claudePlugins(root) : codexPlugins(root) } catch { return [] }
  const key = `kit@${MARKETPLACE}`
  const kit = states[key] === true ? 'enabled' : states[key] === false ? 'disabled' : 'absent'
  const instance = 'reason' in listing ? { unknown: listing.reason }
    : agent === 'claude' ? claudeInstance(listing.doc, root)
      : codexInstance(process.env.CODEX_HOME ?? join(homedir(), '.codex'), listing.doc)
  return prFlowChecks(agent, { kit, instance, leftover: Object.hasOwn(states, LEGACY) })
}

function installedChecks(agent: 'claude' | 'codex', context: Context, written: WrittenState): DoctorCheck[] {
  const keys = written.enabled.get(agent) ?? []
  const codexConfig = written.files.get('.codex/config.toml')?.text ?? ''
  if (!keys.length) return []
  const listing = list(agent, context)
  const rows = keys.map(key => {
    const item = `installed:${key}`
    if ('reason' in listing) return check(agent, 'confirmed', item, 'unchecked', `${key}: ${listing.reason}`)
    if (listing.installed.has(key)) return check(agent, 'confirmed', item, 'ok', `${key} установлен`)
    const [name, marketplace] = key.split('@')
    const fix = agent === 'codex' ? canInstallCodexPlugin(codexConfig, key)
      ? script('mods/install-codex-plugins.sh', name) : `установите плагин в Codex командой codex plugin add ${key}`
      : marketplace === MARKETPLACE ? script('mods/install-mods.sh', name) : script('dependencies/install.sh')
    return check(agent, 'confirmed', item, 'error', `${key} не установлен`, fix)
  })
  return [...rows, ...prFlow(agent, context.root, listing)]
}

type Target = { path: string; type: 'file' | 'directory'; from: string; imports?: string }
type Confirm = (target: Target) => boolean

function collectImports(root: string, written: WrittenState, confirm: Confirm): void {
  const from = join(root, 'CLAUDE.md')
  const entry = claudeImport()
  if (!written.files.get('CLAUDE.md')?.text?.split('\n').some(line => line.trim() === entry)) return
  const queue = [{ path: resolve(root, entry.slice(1)), from }]
  for (const reference of queue) {
    const target: Target = { ...reference, type: 'file', imports: undefined }
    if (!confirm(target) || !target.imports) continue
    for (const line of target.imports.split('\n')) {
      const match = line.match(/^\s*@([^\s]+)\s*$/)
      if (match) queue.push({ path: resolve(dirname(target.path), match[1]), from: target.path })
    }
  }
}

function hookPath(command: string): string | undefined {
  const direct = command.match(/^\s*node "([^"]+)"\s*$/)
  const guarded = command.match(/^(?:f="\$\(git rev-parse --show-toplevel\)\/[^"]+"; )?if \[ -f "([^"]+)" \]; then node "\1"(?: --agent (?:claude|codex))?;(?: else echo '[^']*';)? fi$/)
  const argument = direct?.[1] ?? guarded?.[1]
  if (argument?.startsWith('$CLAUDE_PROJECT_DIR/')) return argument.slice('$CLAUDE_PROJECT_DIR/'.length)
  if (argument?.startsWith('./')) return argument
  if (argument === '$f') return command.match(/^f="\$\(git rev-parse --show-toplevel\)\/([^"]+)";/)?.[1]
}

function collectHooks(agent: 'claude' | 'codex', root: string, written: WrittenState, confirm: Confirm, checks: DoctorCheck[]): void {
  const from = agent === 'claude' ? '.claude/settings.json' : '.codex/hooks.json'
  const doc = written.files.get(from)?.doc
  if (!doc) return
  const hooks = sessionHooks(agent)
  for (const { event, marker } of hooks) {
    let unresolved = false
    for (const command of hookCommands(doc, event).filter(value => value.includes(marker))) {
      const path = hookPath(command)
      if (path && !/[$`\\]/.test(path)) confirm({ path: resolve(root, path), type: 'file', from })
      else unresolved = true
    }
    if (unresolved) {
      checks.push(check(agent, 'confirmed', `file:hook:${event}:${marker}`, 'unchecked',
        `${from}: не удалось определить путь к ${marker} из команды хука ${event}`))
    }
  }
}

function collectTargets(agent: Agent, { root, entries }: Context, written: WrittenState, confirm: Confirm, checks: DoctorCheck[]): void {
  if (agent !== 'opencode') {
    if (agent === 'claude') collectImports(root, written, confirm)
    collectHooks(agent, root, written, confirm, checks)
    return
  }

  const from = 'opencode.jsonc'
  const doc = written.files.get(from)?.doc ?? {}
  for (const path of configuredPaths(doc, 'skills')) {
    confirm({ path: resolve(root, path), type: 'directory', from })
  }
  for (const path of configuredPaths(doc, 'plugins')) {
    if (path.startsWith('./') || path.startsWith('../') || isAbsolute(path)) {
      const type = /\.[cm]?[jt]sx?$/.test(extname(path)) ? 'file' : 'directory'
      confirm({ path: resolve(root, path), type, from })
    }
  }
  for (const entry of entries) {
    if (entry.kind !== 'skill' || typeof entry.source !== 'string') continue
    const override = overrideOf(entry, 'opencode')
    if (override === false) continue
    const source = typeof override === 'object' && typeof override.source === 'string' ? override.source : entry.source
    confirm({ path: resolve(root, KIT_PATH, source, 'SKILL.md'), type: 'file', from: 'registry/components.json' })
  }
}

function fileChecks(agent: Agent, context: Context, written: WrittenState): DoctorCheck[] {
  const { root } = context
  const checks: DoctorCheck[] = []
  const visited = new Set<string>()
  const readImports = new Set<string>()
  const confirm = (target: Target): boolean => {
    const id = `file:${relative(join(root, KIT_PATH), target.path)}`
    const key = `${target.type}:${target.path}`
    if (visited.has(key)) return false
    visited.add(key)
    let found = false
    try {
      const st = statSync(target.path)
      found = target.type === 'file' ? st.isFile() : st.isDirectory()
      if (found && 'imports' in target) {
        const canonical = realpathSync(target.path)
        if (!readImports.has(canonical)) {
          target.imports = readFileSync(target.path, 'utf8')
          readImports.add(canonical)
        }
      }
    } catch (error) {
      found = false
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        checks.push(check(agent, 'confirmed', id, 'unchecked', `${target.path}: ${(error as Error).message}`))
        return false
      }
    }
    checks.push(found ? check(agent, 'confirmed', id, 'ok', `${target.path}: найден`)
      : check(agent, 'confirmed', id, 'error', `${target.from}: отсутствует ${target.path} или имеет неверный тип`,
        `восстановите ${target.path} из закреплённой ревизии либо исправьте ссылку в ${target.from}`))
    return found
  }
  collectTargets(agent, context, written, confirm, checks)
  return checks
}

function cliCheck(agent: Agent, { runner }: Context): DoctorCheck {
  return runner.has(agent)
    ? check(agent, 'confirmed', 'cli', 'ok', `CLI ${agent} найден`)
    : check(agent, 'confirmed', 'cli', 'warning', `CLI ${agent} не найден`, `установите ${agent} и добавьте в PATH`)
}

function plannotatorCheck(context: Context, written: WrittenState): DoctorCheck[] {
  const states = written.files.get('.claude/settings.json')?.doc.enabledPlugins
  if (isObject(states) && states['plannotator@plannotator'] === false) return []
  return [context.runner.has('plannotator')
    ? check('claude', 'confirmed', 'plannotator-cli', 'ok', 'CLI plannotator найден')
    : check('claude', 'confirmed', 'plannotator-cli', 'error', 'CLI plannotator не найден в PATH',
      script('dependencies/install.sh'))]
}

export function confirmedChecks(agent: Agent, context: Context, written: WrittenState): DoctorCheck[] {
  return [
    cliCheck(agent, context),
    ...fileChecks(agent, context, written),
    ...(agent === 'opencode' ? [] : installedChecks(agent, context, written)),
    ...(agent === 'claude' ? plannotatorCheck(context, written) : []),
  ]
}
