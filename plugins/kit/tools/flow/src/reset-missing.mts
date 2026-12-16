import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterReset } from './decision.mts'
import { fileHash, repoRelative } from './evidence.mts'
import { mark } from './history.mts'
import { releaseSessionView } from './plan-review.mts'
import { blocked, ok } from './responses.mts'
import { isDocumentStage } from './stages.mts'
import { writeState } from './store.mts'
import { selectTask, withTaskLock } from './task-access.mts'
import type { FlowResponse } from './types.mts'

export function resetMissing({ root, id, stage, evidence, reason, now }: { root: string; id?: string; stage: string; evidence?: string; reason?: string; now: Date }): FlowResponse {
  const selected = selectTask({ root, id })
  if (!('state' in selected)) return selected.response
  return withTaskLock(root, selected.state.id, () => {
    const loaded = selectTask({ root, id: selected.state.id })
    if (!('state' in loaded)) return loaded.response
    const state = loaded.state
    const index = state.stages.findIndex(item => item.name === stage)
    if (index < 0 || !isDocumentStage(state.stages[index].name)) return blocked('Нужна документная стадия.')
    const target = state.stages[index]
    if (!reason?.trim() || !target.evidence || !target.hash) return blocked('Нужны согласованный документ и причина сброса.')
    const requested = repoRelative(root, root, evidence ?? '')
    const registered = repoRelative(root, root, target.evidence)
    if (requested === null || registered === null || requested !== registered) return blocked('Путь не совпадает с доказательством стадии.')
    try { statSync(resolve(root, registered)); return blocked('Документ доступен; сброс отменён.') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return blocked('Не удалось проверить документ; сброс отменён.') }
    const reset = state.stages.slice(index)
    let hashes: (string | null | undefined)[]
    try { hashes = reset.map(item => item === target ? null : item.hash && item.evidence ? fileHash(root, item.evidence) : undefined) }
    catch { return blocked('Не удалось проверить остальные документы; сброс отменён.') }
    const oldSession = state.session && reset.some(item => item.name === state.session?.stage) ? state.session : undefined
    if (oldSession) delete state.session
    if (state.drift) { state.drift = state.drift.filter(entry => !reset.some(item => item.name === entry.stage)); if (!state.drift.length) delete state.drift }
    if (state.annotated) { state.annotated = state.annotated.filter(name => !reset.some(item => item.name === name)); if (!state.annotated.length) delete state.annotated }
    for (const [offset, item] of reset.entries()) {
      if (item.name === 'implement') delete state.method
      if (isDocumentStage(item.name) && state.reviews) delete state.reviews[item.name]
      if (item.hash && item.evidence) {
        const rest = (state.superseded ?? []).filter(entry => entry.path !== item.evidence)
        state.superseded = hashes[offset] ? [...rest, { path: item.evidence, hash: hashes[offset]! }] : rest
      }
      item.status = 'pending'; delete item.reason; delete item.evidence; delete item.hash
    }
    afterReset(state); mark(state, 'restart', target.name, now, reason.trim()); writeState(root, state)
    if (oldSession) releaseSessionView(root, oldSession)
    return ok(state)
  })
}
