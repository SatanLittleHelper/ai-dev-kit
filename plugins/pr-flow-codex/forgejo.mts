import { main } from './forgejo/cli/main.mts'
import { CliError } from './forgejo/cli/draft.mts'
import { guardDraft } from './hooks/shared/node.ts'

process.exitCode = await main(process.argv.slice(2), guardDraft(CliError))
