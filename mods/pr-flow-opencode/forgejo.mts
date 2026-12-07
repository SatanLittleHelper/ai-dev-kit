import { main } from '../../plugins/kit/tools/forgejo/cli/main.mts'
import { CliError } from '../../plugins/kit/tools/forgejo/cli/draft.mts'
import { guardDraft } from '../../plugins/kit/tools/pr-flow/src/node.ts'

process.exitCode = await main(process.argv.slice(2), guardDraft(CliError))
