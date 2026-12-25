import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { run } from './run.mts'
import { homedir } from 'node:os'
import { recordMark, readActivity } from '../../shared/activity.mts'

export function main(argv = process.argv.slice(2)): Promise<number> {
  return run(argv, {
    mark: key => recordMark({ env: process.env, home: homedir(), key, now: new Date() }),
    activity: key => readActivity(homedir(), key, process.env),
    cwd: process.cwd(),
    env: process.env,
    readFile: path => readFileSync(path, 'utf8'),
    writeFile: (path, content) => writeFileSync(path, content),
    out: text => process.stdout.write(`${text}\n`),
    err: text => process.stderr.write(`${text}\n`),
  })
}

if (process.argv[1] && existsSync(process.argv[1]) && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  process.exitCode = await main()
}
