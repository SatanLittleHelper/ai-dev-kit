import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Plugin } from "@opencode/plugin"
import { nodeRun, register } from './hooks.ts'

const kitRoot = resolve(fileURLToPath(import.meta.url), '../../..')

export default Plugin.define({
  id: "ai-dev-kit.flow-guard",
  async setup(ctx) {
    await register(ctx as unknown as Parameters<typeof register>[0], nodeRun(kitRoot, ctx.location.directory))
  },
})
