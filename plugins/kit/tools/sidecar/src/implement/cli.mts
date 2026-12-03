// Диспетчер группы implement: порт entrypoint skills/codex-implement/scripts/codex-implement.mjs:40–71
// (switch «один-в-один», имена подкоманд не меняются). Экспортирует runImplement(sub, args) для
// cli/main.mts (task 9); при прямом запуске файла сам служит точкой входа (групповой префикс
// `implement` необязателен) — по образцу review/cli.mts.

import { realpathSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fail } from '../common.mts'
import {
  cmdFinish,
  cmdReset,
  cmdResume,
  cmdStart,
  cmdStatus,
  printUsage,
  usageText,
} from './loop.mts'

export async function runImplement(sub: string | undefined, args: string[]): Promise<void> {
  switch (sub) {
    case 'status':
      await cmdStatus(args)
      return
    case 'start':
      await cmdStart(args)
      return
    case 'resume':
      await cmdResume(args)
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

// ---------- standalone entry (до появления cli/main.mts в task 9) ----------
// Тесты вызывают подкоманду напрямую, воркер — с групповым префиксом `implement`; нормализуем оба варианта.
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
  const [sub, ...rest] = head === 'implement' ? argv.slice(1) : argv
  try {
    await runImplement(sub, rest)
  } catch (err: any) {
    process.stderr.write(`sidecar: ${err?.message ?? err}\n`)
    if (process.env.SIDECAR_DEBUG) process.stderr.write(`${err?.stack}\n`)
    process.exit(err?.exitCode ?? 1)
  }
}
