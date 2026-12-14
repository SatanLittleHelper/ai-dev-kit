import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { write as put } from './fixtures.mts'
import { dispatch } from '../cli/run.mts'
import type { Runner, RunResult } from '../src/update.mts'

export { put }
export const SUB = '.claude/ai-dev-kit'

const marketplace = JSON.stringify({
  plugins: ['kit', 'quick-actions', 'angular-best-practices', 'nestjs-best-practices'].map(name => ({ name })),
})

export const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8')

export const emptyDir = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'kit-update-')))

export function project(files: Record<string, string> = {}): string {
  const root = emptyDir()
  const all = {
    [`${SUB}/.git`]: 'gitdir: x\n',
    [`${SUB}/.claude-plugin/marketplace.json`]: marketplace,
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
    step(id: string) {
      const row = report().steps.find((s: { id: string }) => s.id === id)
      assert.ok(row, `нет шага ${id}`)
      return row
    },
  }
}
