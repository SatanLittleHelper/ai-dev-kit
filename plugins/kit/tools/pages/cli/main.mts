import { realHttp } from '../src/net.mts'
import { run } from './run.mts'

process.exitCode = await run(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  http: realHttp,
  now: () => new Date(),
  out: text => process.stdout.write(`${text}\n`),
})
