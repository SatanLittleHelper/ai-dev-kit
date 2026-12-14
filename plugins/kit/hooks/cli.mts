import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkBody } from '../tools/pr-flow/src/check.ts'
import { nodePorts } from '../tools/pr-flow/src/node.ts'

export async function run(args: string[], cwd: string): Promise<number> {
  const baseIndex = args.indexOf('--base')
  const bodyIndex = args.indexOf('--body-file')
  if (baseIndex < 0 || bodyIndex < 0 || !args[baseIndex + 1] || !args[bodyIndex + 1]) {
    process.stderr.write('Использование: --base <ветка> --body-file <файл>\n')
    return 2
  }
  try {
    const body = readFileSync(resolve(cwd, args[bodyIndex + 1]), 'utf8')
    const { problem, warning } = await checkBody(nodePorts(cwd), body, args[baseIndex + 1])
    const message = [problem, warning].filter(Boolean).join(' ')
    if (message) process.stderr.write(message + '\n')
    return problem ? 1 : 0
  } catch {
    process.stderr.write('PR-flow: файл описания недоступен.\n')
    return 2
  }
}
process.exitCode = await run(process.argv.slice(2), process.cwd())
