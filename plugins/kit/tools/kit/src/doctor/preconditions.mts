import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { SUBMODULE } from '../update-config.mts'
import type { Runner } from '../update.mts'

export type SubmoduleState =
  | { kind: 'ok' } | { kind: 'not-initialized' } | { kind: 'stale-pointer' }
  | { kind: 'no-registry' } | { kind: 'absent' } | { kind: 'index-error'; stderr: string }

// Общий предикат (вынесен из doctor.mts). Исходная развилка сохранена ЦЕЛИКОМ: «не инициализирован» =
// `gitlink && !existsSync(kit/.git)` (покрывает и «каталога нет», и «каталог есть, .git нет» — кейс doctor-preconditions U5).
// «stale-pointer» (gitlink + kit/.git) doctor рендерит той же строкой, что и «нет registry» — побайтовость вывода сохранена.
export function submoduleState(runner: Runner, root: string): SubmoduleState {
  const kit = join(root, SUBMODULE)
  if (existsSync(join(kit, 'registry/components.json'))) return { kind: 'ok' }
  const index = runner.run('git', ['ls-files', '--stage', '--', SUBMODULE], root, { timeout: 5_000 })
  if (index.code !== 0) return { kind: 'index-error', stderr: index.stderr.trim() }
  const gitlink = index.stdout.startsWith('160000 ')
  const kitDotGit = existsSync(join(kit, '.git'))
  if (gitlink && !kitDotGit) return { kind: 'not-initialized' }
  if (gitlink && kitDotGit) return { kind: 'stale-pointer' }
  if (existsSync(kit)) return { kind: 'no-registry' }
  return { kind: 'absent' }
}
