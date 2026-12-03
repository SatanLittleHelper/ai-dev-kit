import { run } from './run.mts'

process.exitCode = run(process.argv.slice(2), {
  cwd: process.cwd(),
  out: text => process.stdout.write(`${text}\n`),
  err: text => process.stderr.write(`${text}\n`),
  env: process.env,
})
