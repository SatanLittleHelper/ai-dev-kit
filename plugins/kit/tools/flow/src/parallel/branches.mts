import type { TaskState } from '../types.mts'
import { emptyParallel } from './types.mts'
import type { Branch, ParallelState, Versions } from './types.mts'
import { branchVersions, currentVersions, sameVersions } from './versions.mts'

export type Changed = 'spec' | 'plan' | 'testPlan'

export const parallelOf = (state: TaskState): ParallelState => (state.parallel ??= emptyParallel())

export function startBranches(state: TaskState, only?: Branch): void {
  const { branches } = parallelOf(state)
  for (const name of only ? [only] : (['implement', 'tests'] as const)) branches[name].status = 'running'
}

export function recordBranchResult(state: TaskState, branch: Branch, id: string): void {
  const entry = parallelOf(state).branches[branch]
  entry.status = 'done'
  entry.result = { id, versions: currentVersions(state), valid: true }
  delete entry.reason
  // Новый результат ветки обесценивает прежний общий прогон.
  if (parallelOf(state).run) parallelOf(state).run!.valid = false
}

// Контракт, которого нет в спеке: зависящая ветка останавливается, остальная работа продолжается.
export function requestContract(state: TaskState, branch: Branch, what: string): void {
  const entry = parallelOf(state).branches[branch]
  entry.status = 'stopped'
  entry.reason = `контракт не определён: ${what}`
}

const AFFECTED: Record<Changed, Branch[]> = { spec: ['implement', 'tests'], plan: ['implement'], testPlan: ['tests'] }

// Изменение основания или плана: затронутые ветки останавливаются, результаты и общий прогон устаревают, артефакты остаются.
export function invalidateOn(state: TaskState, changed: Changed): void {
  const parallel = parallelOf(state)
  for (const branch of AFFECTED[changed]) {
    const entry = parallel.branches[branch]
    entry.status = 'stopped'
    entry.reason = `изменено: ${changed}`
    if (entry.result) entry.result.valid = false
  }
  if (parallel.run) parallel.run.valid = false
}

// Результат снова действителен только после проверки на текущих версиях.
export function revalidate(state: TaskState, branch: Branch, check: { checkedAgainst: Versions }): { ok: boolean; reason?: string } {
  const parallel = parallelOf(state)
  const entry = parallel.branches[branch]
  if (!entry.result) return { ok: false, reason: 'У ветки нет результата.' }
  if (!sameVersions(branchVersions(check.checkedAgainst, branch), branchVersions(currentVersions(state), branch))) return { ok: false, reason: 'Проверка выполнена на прежних версиях основания.' }
  entry.result = { ...entry.result, versions: check.checkedAgainst, valid: true }
  // Привязка артефакта получает те же версии, иначе следующая загрузка снова признает результат устаревшим.
  const artifact = parallel.artifacts?.[branch]
  if (artifact) artifact.versions = check.checkedAgainst
  entry.status = 'done'
  delete entry.reason
  return { ok: true }
}
