import { main } from '../tools/forgejo/cli/main.mts'
import { CliError } from '../tools/forgejo/cli/draft.mts'
import { guardDraft } from '../tools/pr-flow/src/node.ts'

process.exitCode = await main(process.argv.slice(2), guardDraft(CliError))
