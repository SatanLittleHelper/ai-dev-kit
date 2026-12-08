import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Plugin } from "@opencode/plugin"
import { guard } from './hooks.ts'

const kitRoot = resolve(fileURLToPath(import.meta.url), '../../..')

export default Plugin.define({
  id: "ai-dev-kit.jira-guard",
  async setup(ctx) {
    await ctx.tool.hook("execute.before", event => guard(event, kitRoot))
  },
})
