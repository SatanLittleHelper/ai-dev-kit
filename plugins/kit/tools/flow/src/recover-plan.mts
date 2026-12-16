import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathsAlias, repoRelative } from './evidence.mts'
import { reviewedPlanSnapshotPath, writeReviewedPlanSnapshot } from './plan-review.mts'
import { reviewedTextWithoutDisagreement } from './review.mts'
import { blocked, currentStage, ok } from './responses.mts'
import { loadTask, selectTask, withTaskLock } from './task-access.mts'
import type { FlowResponse } from './types.mts'

export function recoverPlan({ root, id }: { root: string; id?: string }): FlowResponse {
  const selected = selectTask({ root, id })
  if (!('state' in selected)) return selected.response
  const task = selected.state.id
  return withTaskLock(root, task, () => {
    const loaded = loadTask({ root, id: task })
    if (!('state' in loaded)) return loaded.response
    const state = loaded.state
    const progress = state.reviews?.plan
    if (currentStage(state) !== 'plan' || progress?.status !== 'exhausted' || !progress.draftHash || !/^[a-f0-9]{64}$/.test(progress.draftHash)) {
      return blocked('Нет проверенной версии текущего плана для восстановления.')
    }
    const draft = resolve(root, progress.draft)
    const snapshot = reviewedPlanSnapshotPath(root, task, progress.draftHash)
    if (repoRelative(root, root, draft) === null || repoRelative(root, root, snapshot) === null || pathsAlias(draft, snapshot)) {
      return blocked('Недопустимый путь черновика или снимка.')
    }
    let text: string
    try { text = readFileSync(draft, 'utf8') } catch { return blocked(`Не удалось прочитать черновик ${draft}.`) }
    const reviewed = reviewedTextWithoutDisagreement(text)
    if (reviewed === undefined || createHash('sha256').update(reviewed).digest('hex') !== progress.draftHash) {
      return blocked('Проверенная версия плана недоступна или её хеш не совпадает.')
    }
    if (!writeReviewedPlanSnapshot(snapshot, reviewed)) return blocked(`Не удалось сохранить подтверждённый снимок ${snapshot}.`)
    return ok(state)
  })
}
