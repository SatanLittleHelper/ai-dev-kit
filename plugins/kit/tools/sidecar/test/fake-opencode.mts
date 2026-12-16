import { chmodSync, copyFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE = fileURLToPath(new URL('./fake-opencode-bin.mjs', import.meta.url))

// Копия фейка с правом запуска в каталоге теста; путь подставляется через SIDECAR_BIN_OPENCODE.
export function fakeOpencode(dir: string): string {
  const target = join(dir, 'opencode-fake.mjs')
  copyFileSync(SOURCE, target)
  chmodSync(target, 0o755)
  return target
}

// Журнал запусков фейка: по записи на каждый вызов, `probe` — это проба доступности, а не круг.
export const fakeLog = (path: string): { argv: string[]; probe: boolean }[] =>
  existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
