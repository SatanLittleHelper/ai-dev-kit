import type { EngineInterface, Register } from 'claude-code'

import { checkCommand } from './shared/check.ts'
import type { Ports } from './shared/check.ts'
import { wantsPr } from './shared/commands.ts'
import { buildInstructions, claudeParams } from './shared/instructions.ts'

const ports = ($: EngineInterface): Ports => ({
  git: async args => {
    const { exitCode, stdout } = await $.process.run(['git', ...args])
    return exitCode === 0 ? stdout.trim() : undefined
  },
  readFile: async path => {
    const text = await $.fs.read(path).catch(() => undefined)
    return typeof text === 'string' ? text : undefined
  },
})

export const register: Register = on => {
  on('prompt.submit', ($, e, next) =>
    e.command === undefined && e.isMeta !== true && wantsPr(e.text)
      ? next({ ...e, context: [...(e.context ?? []), buildInstructions(claudeParams($.plugin.root))] })
      : next(e),
  ).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const { problem } = await checkCommand(ports($), e.command)
    return problem === undefined ? next(e) : { deny: `${$.plugin.name}: ${problem}` }
  }).catch(($, e, next) => next(e))
}
