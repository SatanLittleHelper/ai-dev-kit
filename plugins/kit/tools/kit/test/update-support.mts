import { mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { write as put } from './fixtures.mts'
import { dispatch } from '../cli/run.mts'
import type { Runner, RunResult } from '../src/update.mts'

export { put }
export const SUB = '.claude/ai-dev-kit'

const marketplace = JSON.stringify({
  plugins: ['kit', 'pr-flow', 'angular-best-practices', 'nestjs-best-practices'].map(name => ({ name })),
})

// Реестр для файловой фазы update (buildPlan/applyArtifacts читают `${SUB}/registry/components.json`).
// rule:RULES + импортируемые файлы обязательны: codex/opencode адаптеры собирают AGENTS.md через agentsMd
// (adapters/agents-md.mts) и бросают «файл правила не передан» на пропуске цепочки imports + codex.md.
const registry = JSON.stringify({ version: 1, components: [
  { id: 'kit', kind: 'skill-plugin', source: './plugins/kit', delivery: { opencode: { skillsFrom: './plugins/kit/skills' } } },
  { id: 'quick-actions', kind: 'mod', source: './mods/quick-actions', delivery: { codex: false, opencode: { source: './mods/quick-actions-opencode' } } },
  { id: 'pr-flow', kind: 'mod', source: './mods/pr-flow', delivery: { codex: { source: './plugins/pr-flow-codex' } } },
  { id: 'angular-best-practices', kind: 'external-plugin', source: { url: 'https://github.com/alfredoperez/angular-best-practices.git', sha: 'a'.repeat(40) } },
  { id: 'nestjs-best-practices', kind: 'external-plugin', source: { url: 'https://github.com/kadajett/agent-nestjs-skills.git', sha: 'b'.repeat(40) } },
  { id: 'rule:RULES', kind: 'rule', source: './rules/RULES.md', imports: ['core.md'] },
] })

export const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8')

export const emptyDir = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'kit-update-')))

export function project(files: Record<string, string> = {}): string {
  const root = emptyDir()
  const all = {
    [`${SUB}/.git`]: 'gitdir: x\n',
    [`${SUB}/.claude-plugin/marketplace.json`]: marketplace,
    [`${SUB}/registry/components.json`]: registry,
    // цепочка правил, читаемая адаптерами AGENTS.md (imports + codex.md добавляется agents-md.mts)
    [`${SUB}/rules/RULES.md`]: '@core.md\n@codex.md\n',
    [`${SUB}/rules/core.md`]: '# core\n',
    [`${SUB}/rules/codex.md`]: '# codex\n',
    // quick-actions уже включён → C2-U20 видит и `plugin update` (present), и `plugin install` (kit — отсутствует)
    '.claude/settings.json': '{"enabledPlugins":{"quick-actions@ai-dev-kit":true}}\n',
    ...files,
  }
  for (const [path, text] of Object.entries(all)) put(root, path, text)
  return root
}

export const chosen = (...agents: string[]): Record<string, string> => ({
  '.claude/dev-conventions.json': JSON.stringify({ kit: { agents } }),
})

export type FakeOptions = {
  cwd?: string
  missing?: string[]
  on?: (line: string) => Partial<RunResult> | void
}

export function update(root: string, args: string[] = [], options: FakeOptions = {}) {
  const calls: string[] = []
  const cwds: string[] = []
  const heads = ['aaa', 'bbb']
  const runner: Runner = {
    has: command => !options.missing?.includes(command),
    run(command, commandArgs, cwd) {
      const node = command === process.execPath
      const line = [node ? 'node' : command, ...commandArgs].join(' ').replaceAll(`${root}/${SUB}/`, '')
      calls.push(line)
      cwds.push(cwd)
      const custom = options.on?.(line)
      if (custom) return { code: 0, stdout: '', stderr: '', ...custom }
      if (node) return dispatch(commandArgs.slice(1), root, runner)
      let stdout = ''
      if (line === 'git rev-parse --show-toplevel') stdout = `${root}\n`
      else if (line.endsWith('rev-parse HEAD')) stdout = `${heads.shift() ?? 'bbb'}\n`
      return { code: 0, stdout, stderr: '' }
    },
  }
  const result = dispatch(['update', ...args], options.cwd ?? root, runner)
  const report = () => JSON.parse(result.stdout)
  return {
    ...result,
    calls,
    cwds,
    report,
    scripts: () => calls.filter(line => line.startsWith('bash ')),
    // Машинные argv после перезапуска (из `main.mts update --from-sha`): `claude/codex plugin …` и `bash …`,
    // без git/npx — ровно то, что генерируют channelSteps/bootstrapSteps из install-машины.
    argv: () => calls.slice(calls.findIndex(line => line.startsWith('node ') && line.includes('update --from-sha')) + 1)
      .filter(line => /^(bash |claude |codex )/.test(line)),
    step: (id: string) => report().steps.find((s: { id: string }) => s.id === id),
  }
}
