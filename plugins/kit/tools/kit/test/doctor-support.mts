import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dispatch } from '../cli/run.mts'
import type { Runner, RunResult } from '../src/update.mts'
import { createOpenCodeAdapter } from '../src/adapters/opencode.mts'
import { REPO } from '../src/adapters/shared.mts'
import { baseEntries, REPO_ROOT, write, writeRegistry } from './fixtures.mts'

export const KIT = '.claude/ai-dev-kit'

const created: string[] = []
process.on('exit', () => created.forEach(dir => rmSync(dir, { recursive: true, force: true })))

export function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-doctor-')))
  created.push(dir)
  return dir
}

const bin = temp()
const testHome = temp()
symlinkSync(process.execPath, join(bin, 'node'))
for (const [name, body] of [
  ...['claude', 'codex'].map(name => [name, [
    'state="$KIT_DOCTOR_TEST_STATE.$(basename "$0")"',
    'case "$1 $2 $3" in',
    '  "plugin marketplace list") echo "[]";;',
    '  "plugin marketplace add") marketplace="${4##*/}"; touch "$state.marketplace.${marketplace%.git}";;',
    '  "plugin install "*|"plugin add "*)',
    '    test -f "$state.marketplace.${3##*@}" || exit 1',
    '    printf "%s\\n" "$3" >> "$state";;',
    'esac',
  ].join('\n')]),
  ['git', [
    'case "$*" in',
    '  "rev-parse --show-toplevel") pwd -P;;',
    '  "rev-parse --git-path hooks") echo .git/hooks;;',
    '  "config --get submodule.recurse") echo true;;',
    '  "submodule update "*) touch "$KIT_DOCTOR_TEST_STATE.git-update"; exit 1;;',
    '  *) echo "Unexpected git call: $*" >&2; exit 1;;',
    'esac',
  ].join('\n')],
  ['plannotator', 'echo 1\n'],
]) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}`)
  chmodSync(join(bin, name), 0o755)
}

export function shEnv(root: string): NodeJS.ProcessEnv {
  return { PATH: `${bin}:/usr/bin:/bin`, HOME: testHome, KIT_DOCTOR_TEST_STATE: join(root, '.git/doctor-state') }
}

export function sh(root: string, script: string, ...args: string[]): void {
  const r = spawnSync('bash', [join(KIT, script), ...args], { cwd: root, env: shEnv(root), encoding: 'utf8', input: '', detached: true })
  if (r.status !== 0) throw new Error(`${script}: ${r.error?.message ?? r.stderr}`)
}

// Настоящий Runner поверх PATH с фикстурными CLI: эффекты install/run.mts исполняются
// скриптами кита, внешние агенты — бинарниками из bin (сеть не нужна).
export function realRunner(root: string): Runner {
  return {
    has: command => spawnSync('bash', ['-c', `command -v ${command}`], { env: shEnv(root), encoding: 'utf8' }).status === 0,
    run(command, args, cwd, options) {
      const r = spawnSync(command, args, {
        cwd, env: { ...shEnv(root), GIT_TERMINAL_PROMPT: '0' }, encoding: 'utf8',
        input: options?.input ?? '', timeout: options?.timeout, maxBuffer: 16 * 1024 * 1024,
      })
      return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.error?.message || r.stderr || '' }
    },
  }
}

let template: string | undefined

// Проект с копией кита (без настроек агентов): общая стартовая точка install-паритетов.
export function kitCopyProject(files: Record<string, string> = {}): string {
  const root = temp()
  for (const path of ['setup.sh', 'mods', 'rules', 'registry', '.claude-plugin', 'dependencies', 'defaults',
    'plugins/kit/skills', 'plugins/kit/tools/kit', 'plugins/kit/tools/pr-flow']) {
    cpSync(join(REPO_ROOT, path), join(root, KIT, path), { recursive: true })
  }
  mkdirSync(join(root, '.git'))
  for (const [path, content] of Object.entries(files)) write(root, path, content)
  return root
}

function buildInstalledFixture(): string {
  const root = kitCopyProject()
  sh(root, 'setup.sh', '--agents', 'claude')
  sh(root, 'rules/build-agents-md.sh')
  sh(root, 'mods/install-codex-plugins.sh', 'kit')
  sh(root, 'rules/hooks/install-flow-guard.sh', '--codex')
  sh(root, 'mods/install-opencode.sh')
  return root
}

let installedTemplate: string | undefined
export function installedProject(): string {
  installedTemplate ??= buildInstalledFixture()
  const root = temp()
  cpSync(installedTemplate, root, { recursive: true })
  return root
}

// «Обнажённый» корень: kit как подмодуль с реестром и rule-файлами, но без
// settings.json/.codex/opencode.jsonc/AGENTS.md/CLAUDE.md — стартовая точка install.
export function bareProject(): string {
  const root = temp()
  buildUnitKit(root)
  return root
}

// Общая голова unit-фикстур: реестр, rule-источники, скрипты хуков и точки скиллов.
function buildUnitKit(root: string) {
  const kit = join(root, KIT)
  const entries = [...baseEntries(), { id: 'rule:RULES', kind: 'rule', source: './rules/RULES.md', imports: ['core.md', 'base/naming.md'] }]
  writeRegistry(kit, entries)
  write(root, `${KIT}/rules/core.md`, '# rules/core.md\n')
  write(root, `${KIT}/rules/base/naming.md`, '# rules/base/naming.md\n')
  write(root, `${KIT}/rules/codex.md`, '# rules/codex.md\n')
  write(kit, 'rules/RULES.md', '@core.md\n@base/naming.md\n')
  for (const path of ['rules/hooks/enforce-commit-rules.js', 'rules/hooks/flow-guard.js', 'rules/hooks/kit-sync.js',
    'rules/hooks/jira-guard.js',
    'plugins/kit/skills/roadmap/SKILL.md', 'mods/quick-actions-opencode/index.js']) write(kit, path, 'fixture\n')
  return entries
}

export function buildUnitFixture(): string {
  const root = temp()
  const entries = buildUnitKit(root)
  const kit = join(root, KIT)
  const rels = ['rules/core.md', 'rules/base/naming.md', 'rules/codex.md']
  const existing = Object.fromEntries(rels.map(rel => [`${KIT}/${rel}`, `# ${rel}\n`]))
  const hook = (prefix: string, name: string) => ({
    hooks: [{ type: 'command', command: `node "${prefix}${KIT}/rules/hooks/${name}"` }],
  })
  const hooks = (prefix: string, codex = false) => ({
    SessionStart: ['kit-sync.js', 'flow-guard.js'].map(name =>
      ({ ...hook(prefix, name), ...(codex ? { matcher: 'startup' } : {}) })),
    Stop: [hook(prefix, 'flow-guard.js')],
    PreToolUse: [{ ...hook(prefix, 'flow-guard.js'), matcher: 'Bash' }, { ...hook(prefix, 'jira-guard.js'), matcher: 'mcp__.*__jira_.*' }],
  })
  write(root, 'CLAUDE.md', `@${KIT}/rules/RULES.md\n`)
  write(root, '.claude/settings.json', JSON.stringify({
    extraKnownMarketplaces: { 'ai-dev-kit': { source: { source: 'github', repo: REPO }, autoUpdate: true } },
    enabledPlugins: Object.fromEntries(PLUGINS.map(id => [id, true])),
    hooks: { ...hooks('$CLAUDE_PROJECT_DIR/'), PreToolUse: [...hooks('$CLAUDE_PROJECT_DIR/').PreToolUse, { ...hook('$CLAUDE_PROJECT_DIR/', 'enforce-commit-rules.js'), matcher: 'Bash' }] },
  }, null, 2))
  write(root, '.codex/hooks.json', JSON.stringify({ hooks: hooks('./', true) }, null, 2))
  write(root, '.codex/config.toml', CODEX_PLUGINS.map(id => `[plugins."${id}"]\nenabled = true\n`).join('\n'))
  for (const artifact of createOpenCodeAdapter().project(entries, existing)) {
    write(root, artifact.path, artifact.content)
  }
  return root
}

export function project(): string {
  template ??= buildUnitFixture()
  const root = temp()
  cpSync(template, root, { recursive: true })
  return root
}

export const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8')

export function editText(root: string, path: string, from: string | RegExp, to = ''): void {
  const before = read(root, path)
  const after = before.replace(from, to)
  if (after === before) throw new Error(`${path}: нечего менять (${from})`)
  write(root, path, after)
}

export function editJson(root: string, path: string, mutate: (doc: any) => void): void {
  const doc = JSON.parse(read(root, path))
  mutate(doc)
  write(root, path, `${JSON.stringify(doc, null, 2)}\n`)
}

export function removeHook(root: string, path: string, event: string, marker: string): void {
  editJson(root, path, doc => {
    doc.hooks[event] = doc.hooks[event].filter((entry: any) => !entry.hooks.some((h: any) => h.command.includes(marker)))
  })
}

export const PLUGINS = [
  'kit@ai-dev-kit', 'quick-actions@ai-dev-kit', 'pr-flow@ai-dev-kit',
  'superpowers@superpowers-marketplace', 'plannotator@plannotator',
]
export const CODEX_PLUGINS = ['kit@ai-dev-kit', 'pr-flow@ai-dev-kit']

export type Fake = {
  missing?: string[]
  claude?: object[]
  codex?: string[]
  on?: (line: string) => Partial<RunResult> | void
}
export type Call = { line: string; timeout?: number; readOnly?: boolean }

export function fakeRunner(root: string, fake: Fake = {}, calls: Call[] = []): Runner {
  return {
    has: command => !fake.missing?.includes(command),
    run(command, args, _cwd, options) {
      const line = [command, ...args].join(' ')
      calls.push({ line, timeout: options?.timeout, readOnly: options?.readOnly })
      const custom = fake.on?.(line)
      if (custom) return { code: 0, stdout: '', stderr: '', ...custom }
      let stdout = ''
      if (line === 'git rev-parse --show-toplevel') stdout = `${root}\n`
      else if (command === 'claude') stdout = JSON.stringify(fake.claude ?? PLUGINS.map(id => ({ id, scope: 'user' })))
      else if (command === 'codex') {
        stdout = JSON.stringify({ installed: (fake.codex ?? CODEX_PLUGINS).map(pluginId => ({ pluginId, installed: true })) })
      } else if (command.endsWith('/node_modules/.bin/prettier')) stdout = options?.input ?? ''
      return { code: 0, stdout, stderr: '' }
    },
  }
}

export function doctorRun(root: string, fake: Fake = {}, args: string[] = []) {
  const calls: Call[] = []
  const result = dispatch(['doctor', ...args], root, fakeRunner(root, fake, calls))
  const report = () => JSON.parse(result.stdout)
  return {
    ...result,
    calls,
    report,
    find(id: string) {
      const row = report().checks.find((c: { id: string }) => c.id === id)
      assert.ok(row, `нет проверки ${id}`)
      return row
    },
    status: (id: string): string | undefined => report().checks.find((c: { id: string }) => c.id === id)?.status,
    problems: () => report().checks.filter((c: { status: string }) => c.status === 'error' || c.status === 'warning'),
  }
}

export { mkdirSync, write }

// `kit install` настоящим прогоном установщиков на PATH с фикстурными CLI (паритеты I1/I2).
export function kitInstall(root: string, args: string[] = []) {
  return dispatch(['install', ...args], root, realRunner(root), {
    tty: false,
    prompt: () => {
      throw new Error('install не должен запрашивать терминал в тесте')
    },
  })
}

// Побайтный снимок дерева; состояние фейковых CLI (doctor-state*) в сравнение не входит.
export function treeSnapshot(root: string): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      const rel = path.slice(root.length + 1)
      if (rel.startsWith('.git/') && name.startsWith('doctor-state')) continue
      if (statSync(path).isDirectory()) walk(path)
      else files[rel] = readFileSync(path, 'utf8')
    }
  }
  walk(root)
  return files
}
