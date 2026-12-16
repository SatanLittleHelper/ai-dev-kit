// Диспетчер группы review. Экспортирует runReview(sub, args) для cli/main.mts; при прямом
// запуске файла сам служит точкой входа (групповой префикс `review` необязателен) — этим
// пользуются фоновый worker-spawn и тесты.

import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fail, parseArgs, resolveTarget, stateDirFor } from '../common.mts'
import {
  acquireLaunchLock,
  cmdFinish,
  cmdNext,
  cmdRecordIteration,
  cmdReset,
  cmdStatus,
  printUsage,
  probeBeforeBackground,
  requireRecordedResponse,
  usageText,
  usesSubagent,
} from './loop.mts'
import {
  readSessionUsage,
  reviewUsage,
  runReviewWorker,
  startReview,
  waitReview,
  waitTimeoutMs,
} from './background.mts'

const STATE_ROOT = '.doc-review'

function requireDocPath(positional: string[]): string {
  if (positional.length === 0) fail('doc-path is required')
  return positional[0]!
}

export async function runReview(sub: string | undefined, args: string[]): Promise<void> {
  switch (sub) {
    case 'status':
      await cmdStatus(args)
      return
    case 'next':
    case 'wait':
    case 'usage':
    case 'background-worker': {
      const { flags, positional } = parseArgs(args)
      if (sub === 'next' && !flags.background) {
        await cmdNext(args)
        return
      }
      const doc = resolveTarget(requireDocPath(positional), { label: 'doc', allowMissing: sub === 'usage' })
      const { dir } = stateDirFor(doc, STATE_ROOT, 'doc_path')
      if (sub === 'background-worker') {
        runReviewWorker(dir, positional[1]!, doc.abs)
        return
      }
      if (sub === 'next') {
        const argv = args.filter((arg) => arg !== '--background')
        if (usesSubagent(doc, { dir }, flags)) {
          requireRecordedResponse({ dir })
          await cmdNext(argv)
          return
        }
        const releaseLock = acquireLaunchLock(dir)
        try {
          const started = await startReview({ dir, argv, doc: doc.abs, agent: flags.agent, beforeStart: () => probeBeforeBackground(doc, { dir }, flags) })
          process.stdout.write(JSON.stringify(started) + '\n')
        } finally {
          releaseLock()
        }
        return
      }
      if (sub === 'usage') {
        const main = typeof flags['session-log'] === 'string'
          ? readSessionUsage({ path: flags['session-log'], since: typeof flags.since === 'string' ? flags.since : undefined, until: typeof flags.until === 'string' ? flags.until : undefined })
          : null
        process.stdout.write(JSON.stringify({ ...reviewUsage(dir), main }) + '\n')
        return
      }
      let timeout = 0
      try {
        timeout = waitTimeoutMs(flags.timeout)
      } catch (error: any) {
        fail(error.message)
      }
      process.stdout.write(JSON.stringify(await waitReview(dir, timeout, typeof flags.id === 'string' ? flags.id : undefined)) + '\n')
      return
    }
    case 'session-usage': {
      const { flags } = parseArgs(args)
      const path = typeof flags['session-log'] === 'string' ? flags['session-log'] : typeof flags.path === 'string' ? flags.path : undefined
      if (!path) fail('session-usage requires --session-log=<path>')
      process.stdout.write(JSON.stringify(readSessionUsage({
        path: path as string,
        since: typeof flags.since === 'string' ? flags.since : undefined,
        until: typeof flags.until === 'string' ? flags.until : undefined,
      })) + '\n')
      return
    }
    case 'record-iteration':
      await cmdRecordIteration(args)
      return
    case 'finish':
      await cmdFinish(args)
      return
    case 'reset':
      await cmdReset(args)
      return
    case '--help':
    case '-h':
    case undefined:
      printUsage()
      return
    default:
      fail(`unknown command: ${sub}\n\n${usageText()}`)
  }
}

// Точка входа запускается воркером с групповым префиксом `review` (см. background.mts),
// а тесты могут вызывать подкоманду напрямую — нормализуем оба варианта.
function isMain(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return import.meta.url === pathToFileURL(entry).href
  }
}

if (isMain()) {
  const argv = process.argv.slice(2)
  const head = argv[0]
  const [sub, ...rest] = head === 'review' ? argv.slice(1) : argv
  try {
    await runReview(sub, rest)
  } catch (err: any) {
    process.stderr.write(`sidecar: ${err?.message ?? err}\n`)
    if (process.env.SIDECAR_DEBUG) process.stderr.write(`${err?.stack}\n`)
    process.exit(err?.exitCode ?? 1)
  }
}
