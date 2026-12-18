import { fileHash } from '../evidence.mts'
import { writeState } from '../store.mts'
import type { TaskState } from '../types.mts'
import { parallelOf } from './branches.mts'
import type { Branch, Versions } from './types.mts'
import { branchVersions, currentVersions, sameVersions } from './versions.mts'

export const recordBase = (state: TaskState, revision: string): void => { parallelOf(state).baseRevision = revision }

// Артефакт ветки — файл-доказательство её стадии (tmp/flow/<id>/<стадия>.md); хеш записывается при фиксации результата.
export function sealArtifact(root: string, state: TaskState, branch: Branch, path: string): void {
  const hash = fileHash(root, path)
  if (hash === null) throw new Error(`Артефакт не найден: ${path}`)
  const parallel = parallelOf(state)
  parallel.artifacts = { ...parallel.artifacts, [branch]: { path, hash, versions: currentVersions(state) } }
}

// После прерывания: целостность артефактов сверяется с записанными хешами и версиями.
export function recover(root: string, state: TaskState): { problems: string[]; reassemble: boolean } {
  const parallel = state.parallel
  if (!parallel) return { problems: [], reassemble: false }

  const problems: string[] = []
  const invalidate = (branch: Branch): void => {
    const result = parallel.branches[branch]?.result
    if (result) result.valid = false
  }
  for (const [branch, artifact] of Object.entries(parallel.artifacts ?? {})) {
    if (fileHash(root, artifact.path) !== artifact.hash) {
      problems.push(`Артефакт ветки ${branch} изменён или отсутствует: ${artifact.path}.`)
      invalidate(branch as Branch)
    }
  }
  // Версии результата и его артефакта должны совпадать с версиями текущего основания.
  for (const branch of ['implement', 'tests'] as const) {
    const result = parallel.branches[branch].result
    const artifact = parallel.artifacts?.[branch]
    const own = (versions: Versions) => branchVersions(versions, branch)
    if (result?.valid && (!sameVersions(own(result.versions), own(currentVersions(state))) || (artifact && !sameVersions(own(artifact.versions), own(result.versions))))) {
      problems.push(`Версия результата ветки ${branch} не соответствует текущему основанию.`)
      invalidate(branch)
    }
  }

  // Незавершённый прогон не удаляется: он продолжается командами run entry/finish или заменяется новым run begin; пока он не завершён, runVerdict его не засчитывает.
  const reassemble = parallel.run !== undefined && !(parallel.run.finished && parallel.run.state)
  return { problems, reassemble }
}

// Точка входа после возможного прерывания (flow status / flow next): проверяет артефакты, сохраняет недействительность и возвращает пояснение для агента.
export function recoveryNote(root: string, state: TaskState): string | undefined {
  const outcome = recover(root, state)
  if (outcome.problems.length > 0) writeState(root, state)
  const text = [...outcome.problems, ...(outcome.reassemble ? ['Общий прогон не завершён и не засчитывается: продолжите его (flow parallel run entry/finish) или начните заново (flow parallel run begin).'] : [])].join(' ')
  return text || undefined
}
