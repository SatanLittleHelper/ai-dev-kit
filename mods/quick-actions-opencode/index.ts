import { Plugin } from "@opencode/plugin"

// Server-часть-заглушка. Без неё OpenCode не раздаёт пакет как активный плагин:
// ./tui грузится автоматически, только когда стоит рядом с server-частью
// (opencode.ai/docs/build/plugins/cli → «Publish and load»).
export default Plugin.define({
  id: "ai-dev-kit.quick-actions.server",
  setup() {},
})
