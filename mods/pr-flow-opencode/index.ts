import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Plugin } from "@opencode/plugin"
import { buildInstructions, openCodeParams } from '../../plugins/kit/tools/pr-flow/src/instructions.ts'
import { addInstructions, guard } from './hooks.ts'

const kitRoot = resolve(fileURLToPath(import.meta.url), '../../..')

export default Plugin.define({
  id: "ai-dev-kit.pr-flow",
  async setup(ctx) {
    const instructions = buildInstructions(openCodeParams(kitRoot))
    await ctx.session.hook("context", async event => {
      const stored = await ctx.session.context({ sessionID: event.sessionID }).catch(() => [])
      addInstructions(event, instructions, stored)
    })
    await ctx.tool.hook("execute.before", event => guard(event, ctx.location.directory))
  },
})
