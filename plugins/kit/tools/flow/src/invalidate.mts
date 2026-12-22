import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { verifyArchive } from '../../roadmap/src/archive.mts'
import { afterReset, decisionOf } from './decision.mts'
import { fileHash } from './evidence.mts'
import { onDocumentChange } from './parallel/basis.mts'
import { releaseSessionView } from './plan-review.mts'
import { isDocumentStage } from './stages.mts'
import type { DocumentStageName } from './stages.mts'
import type { ResetNotice, TaskState } from './types.mts'

// Находит первую стадию, чей документ удалён после согласования (или у диагноза сменился decision), и возвращает в «ожидает» её и все последующие.
// Изменение содержимого согласованного документа стадий не сбрасывает: оно запоминается как расхождение (drift), а принимает его flow sync.
// Если правка внесена во время работы над более поздним документом, принять её можно только после его approved; иначе сразу.
function recordDrift(state: TaskState, stage: TaskState['stages'][number], hash: string): boolean {
  if (!isDocumentStage(stage.name) || stage.evidence === undefined) return false

  const known = state.drift?.find(entry => entry.stage === stage.name)
  if (known) {
    known.hash = hash
    onDocumentChange(state, stage.name as DocumentStageName)
    return true
  }

  const pending = state.stages.find(candidate => candidate.status === 'pending')
  const during = pending && state.stages.indexOf(pending) > state.stages.indexOf(stage) && isDocumentStage(pending.name) ? pending.name : stage.name
  state.drift = [...(state.drift ?? []), { stage: stage.name as DocumentStageName, path: stage.evidence, hash, since: during }]
  onDocumentChange(state, stage.name as DocumentStageName)
  return true
}

function changesDecision(root: string, state: TaskState, stage: TaskState['stages'][number]): boolean {
  return stage.name === 'diagnosis' && decisionOf(readFileSync(resolve(root, stage.evidence!), 'utf8')) !== state.decision
}

// После review план и тест-план могут отсутствовать: roadmap close убирает их в архив.
// Спеку он удаляет вместе с роадмапом, поэтому её отсутствие допустимо только при копии в архиве с тем же хешем.
export function isToleratedMissing(root: string, state: TaskState, stageName: string): boolean {
  // Документ, удалённый самим done pr после создания PR: отметка действует, только пока хеш стадии тот же.
  const stage = state.stages.find(candidate => candidate.name === stageName)
  if (stage?.hash && stage.removed === stage.hash) return true

  if (!state.stages.some(candidate => candidate.name === 'review' && candidate.status === 'done')) return false
  if (stageName === 'plan' || stageName === 'test-plan') return true

  const [, slug, folder] = /^docs\/([^/]+)\/steps\/([^/]+)\/?$/.exec(state.stepDir ?? '') ?? []
  if (stageName !== 'spec' || !slug || !stage?.evidence || !stage.hash) return false

  return verifyArchive(resolve(root, 'tmp/archive', slug, folder, basename(stage.evidence)), stage.hash).ok
}

export function invalidate(root: string, state: TaskState): ResetNotice | undefined {
  for (const [index, stage] of state.stages.entries()) {
    if (stage.hash === undefined || stage.evidence === undefined) continue

    const current = fileHash(root, stage.evidence)
    if (current === stage.hash) continue
    if (current === null && isToleratedMissing(root, state, stage.name)) continue
    if (current === null) throw new Error(`Документ стадии ${stage.name} недоступен: ${stage.evidence}`)

    if (current !== null && !changesDecision(root, state, stage) && recordDrift(state, stage, current)) continue

    const file = stage.evidence
    const reset = state.stages.slice(index)
    // Собрать доказательства до удаления копии сессии и изменения состояния.
    const hashes = reset.map(target => target.hash !== undefined && target.evidence !== undefined
      ? target === stage ? current : fileHash(root, target.evidence)
      : undefined)
    if (state.session && reset.some(target => target.name === state.session?.stage)) {
      releaseSessionView(root, state.session)
      delete state.session
    }
    if (state.drift) {
      state.drift = state.drift.filter(entry => !reset.some(target => target.name === entry.stage))
      if (state.drift.length === 0) delete state.drift
    }
    if (state.annotated) {
      state.annotated = state.annotated.filter(name => !reset.some(target => target.name === name))
      if (state.annotated.length === 0) delete state.annotated
    }
    for (const [offset, target] of reset.entries()) {
      if (target.name === 'implement') delete state.method
      if (isDocumentStage(target.name) && state.reviews) delete state.reviews[target.name]
      if (target.hash !== undefined && target.evidence !== undefined) {
        const hash = hashes[offset] ?? null
        const superseded = (state.superseded ?? []).filter(entry => entry.path !== target.evidence)
        state.superseded = hash === null ? superseded : [...superseded, { path: target.evidence, hash }]
      }
      target.status = 'pending'
      delete target.reason
      delete target.evidence
      delete target.hash
    }

    afterReset(state)

    return { file, reason: current === null ? 'deleted' : 'changed', stages: reset.map(target => target.name) }
  }

  return undefined
}
