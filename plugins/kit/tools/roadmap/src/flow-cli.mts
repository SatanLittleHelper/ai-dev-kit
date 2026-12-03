import { fileURLToPath } from 'node:url'

// CLI инструмента flow: roadmap обращается к нему только как к процессу, формат состояния остаётся внутренним делом flow.
export const FLOW_CLI = fileURLToPath(new URL('../../flow/cli/main.mts', import.meta.url))
