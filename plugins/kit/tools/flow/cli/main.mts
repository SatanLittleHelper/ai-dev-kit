import { existsSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { repositoryRoot } from '../src/root.mts'
import { releaseOwned } from '../src/waiting.mts'
import { parseArgs } from './args.mts'
import { run } from './run.mts'
import { homedir } from 'node:os'
import { recordMark } from '../../shared/activity.mts'

export function main(argv = process.argv.slice(2)): number {
  return run(argv, { mark: key => recordMark({ env: process.env, home: homedir(), key, now: new Date() }), cwd: process.cwd(), out: text => process.stdout.write(`${text}\n`), write: text => process.stdout.write(text) })
}

const SIGNALS = { SIGTERM: 143, SIGINT: 130, SIGHUP: 129 } as const

// flow wait блокирует поток синхронным циклом, поэтому цикл идёт в worker-потоке, а обработчики сигналов остаются в основном:
// по сигналу worker останавливается, затем снимаются маркеры этого процесса и процесс завершается.
function mainWait(argv: string[]): void {
  const cwd = process.cwd()
  const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { argv, cwd } })
  for (const [signal, code] of Object.entries(SIGNALS)) {
    process.on(signal, () => {
      // Сначала останавливаем worker: иначе он мог бы снова записать маркер после снятия.
      const finish = (): never => {
        const root = repositoryRoot(cwd)
        if (root) releaseOwned(root, process.pid)
        process.exit(code)
      }
      setTimeout(finish, 2000).unref()
      worker.terminate().then(finish, finish)
    })
  }
  worker.on('message', (message: { out: string; code: number }) => {
    process.stdout.write(message.out)
    process.exitCode = message.code
  })
  worker.on('error', error => {
    process.stderr.write(`${error.stack ?? error}\n`)
    process.exitCode = 1
  })
}

if (!isMainThread) {
  const { argv, cwd } = workerData as { argv: string[]; cwd: string }
  let out = ''
  const code = run(argv, { cwd, out: text => { out += `${text}\n` } })
  parentPort!.postMessage({ out, code })
} else if (process.argv[1] && existsSync(process.argv[1]) && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const argv = process.argv.slice(2)
  if (parseArgs(argv).command === 'wait') mainWait(argv)
  else process.exitCode = main(argv)
}
