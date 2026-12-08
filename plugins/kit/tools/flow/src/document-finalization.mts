import { createHash, randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { applyDecision, decisionOf } from './decision.mts'
import { dueDrift } from './drift.mts'
import { fileHash, pathsAlias, repoRelative } from './evidence.mts'
import { mark } from './history.mts'
import { planReviewPath, releaseSessionView } from './plan-review.mts'
import { blocked, currentStage } from './responses.mts'
import { isDocumentStage } from './stages.mts'
import type { DocumentStageName } from './stages.mts'
import { writeState } from './store.mts'
import type { Drift, FlowResponse, Session, TaskState } from './types.mts'

export type DocumentSnapshot = Pick<Session, 'draft' | 'draftHash' | 'target' | 'reviewView' | 'docReviewSkipped'> & {
  stage: DocumentStageName
}

export const staleDraft = (): FlowResponse =>
  blocked('Черновик удалён или изменён после показа в Plannotator. Повторите flow submit.')

// Документ, получивший замечания, мог изменить то, на что опираются ранние документы: после approved их нужно актуализировать.
export function requireActualization(state: TaskState, stageName: DocumentStageName): void {
  if (!state.annotated?.includes(stageName)) return

  state.annotated = state.annotated.filter(name => name !== stageName)
  if (state.annotated.length === 0) delete state.annotated
  const earlier = state.stages.slice(0, state.stages.findIndex(candidate => candidate.name === stageName))
  for (const stage of earlier) {
    if (!isDocumentStage(stage.name) || stage.evidence === undefined || stage.hash === undefined) continue
    if (state.drift?.some(entry => entry.stage === stage.name)) continue

    state.drift = [...(state.drift ?? []), { stage: stage.name, path: stage.evidence, hash: stage.hash, since: stageName }]
  }
}

export function approved(
  state: TaskState,
  doc: Pick<Session, 'stage' | 'target' | 'feedback' | 'docReviewSkipped'>,
  plannotatorSkipped = false,
  suggestReReview = false,
): FlowResponse {
  const due = dueDrift(state)
  const instruction = [
    due.length === 0 ? undefined : `Документ согласован с замечаниями. Перепишите ${due.map(entry => `${entry.stage} (${entry.path})`).join(', ')} под принятые изменения (правьте только противоречия; пользователь эти правки не проверяет, в Plannotator их не показывайте) и выполните flow sync.`,
    suggestReReview ? 'Документ прошёл замечания человека после агентского ревью: предложите пользователю отправить согласованную версию на повторное ревью агентом (явный вызов kit:doc-review); без его согласия не запускайте. Существенные замечания повторного ревью покажите пользователю — правки решает он.' : undefined,
  ].filter(Boolean).join(' ') || undefined

  return {
    result: 'approved', task: state.id, stage: doc.stage, target: doc.target,
    ...(doc.feedback ? { feedback: doc.feedback } : {}),
    ...(plannotatorSkipped ? { plannotatorSkipped: true as const } : {}),
    ...(doc.docReviewSkipped ? { docReviewSkipped: true as const } : {}),
    ...(instruction ? { instruction } : {}),
  }
}

export function removeApprovedDraft(root: string, doc: Pick<Session, 'draft' | 'draftHash' | 'target'>): void {
  if (repoRelative(root, root, doc.draft) === null || pathsAlias(resolve(root, doc.target), doc.draft)) return
  if (fileHash(root, doc.draft) !== doc.draftHash) return
  rmSync(doc.draft, { force: true })
}

// Единое сохранение согласованного документа: ручной маршрут (после решения Plannotator) и автоматический (skipPlannotator).
export function finalizeDocument(
  root: string, state: TaskState, doc: DocumentSnapshot, manualSession?: Session, feedback?: string,
): FlowResponse {
  const stage = state.stages.find(candidate => candidate.name === doc.stage)
  if (!stage || currentStage(state) !== stage.name) return blocked(`Стадия ${doc.stage} уже не ожидает согласования.`)

  const target = resolve(root, doc.target)
  if (repoRelative(root, root, target) === null) return blocked(`Целевой путь вне репозитория: ${doc.target}.`)
  const draft = repoRelative(root, root, doc.draft)
  if (draft === null || pathsAlias(target, doc.draft)) return blocked(`Недопустимый путь черновика: ${doc.draft}.`)

  try {
    const bytes = existsSync(doc.draft) ? readFileSync(doc.draft) : null
    const hash = bytes && createHash('sha256').update(bytes).digest('hex')
    if (!bytes || hash !== doc.draftHash) {
      if (manualSession) {
        manualSession.status = 'stale'
        writeState(root, state)
        releaseSessionView(root, manualSession)
      }
      return staleDraft()
    }

    const view = doc.reviewView
    if (view && (view.path !== planReviewPath(doc.draft) || repoRelative(root, root, view.path) === null ||
      fileHash(root, view.path) !== view.hash)) {
      if (manualSession) {
        manualSession.status = 'stale'
        writeState(root, state)
        releaseSessionView(root, manualSession)
      }
      return blocked('Копия плана изменена после показа в Plannotator. Повторите flow submit.')
    }

    // Автоматическая ветка не закрывает стадию, пока ранний документ расходится с согласованным; восстановление хеша снимает блок.
    const restored: Drift[] = []
    if (!manualSession) {
      for (const entry of state.drift ?? []) {
        const earlier = state.stages.find(candidate => candidate.name === entry.stage)
        if (!earlier || earlier.hash === undefined) continue
        const actual = fileHash(root, entry.path)
        if (actual === earlier.hash) restored.push(entry)
        else return blocked(`Ранний документ расходится с согласованным: ${entry.path}. Верните согласованную версию и повторите flow submit, либо вернитесь к стадии ${entry.stage}.`)
      }
    }

    const previous = fileHash(root, target)
    const owned = state.superseded?.some(entry => entry.path === doc.target && entry.hash === previous)
    if (existsSync(target) && previous !== hash && !owned) return blocked(`Целевой файл уже существует и отличается от черновика: ${doc.target}.`)

    if (previous !== hash) {
      mkdirSync(dirname(target), { recursive: true })
      const temporary = `${target}.${randomUUID()}.tmp`
      try {
        writeFileSync(temporary, bytes, { flag: 'wx' })
        if (owned) {
          if (fileHash(root, target) !== previous) return blocked(`Целевой файл изменился: ${doc.target}.`)
          renameSync(temporary, target)
        } else {
          linkSync(temporary, target)
        }
      } finally {
        rmSync(temporary, { force: true })
      }
    }

    stage.status = 'done'
    stage.evidence = doc.target
    stage.hash = hash
    if (manualSession) {
      manualSession.status = 'closed'
      if (feedback) manualSession.feedback = feedback
    }
    if (state.superseded) state.superseded = state.superseded.filter(entry => entry.path !== doc.target)
    // Повторное ревью предлагаем только когда агентское ревью действительно было (не пропущено настройкой)
    // и текст менялся уже в цикле с человеком (его замечания): иначе согласован == проверено.
    const suggestReReview = doc.stage !== 'diagnosis' && !doc.docReviewSkipped &&
      state.reviews?.[doc.stage]?.status === 'done' && (state.annotated?.includes(doc.stage) ?? false)
    requireActualization(state, stage.name as DocumentStageName)
    if (stage.name === 'diagnosis') {
      state.decision = decisionOf(bytes.toString('utf8'))
      applyDecision(state)
    }
    mark(state, 'done', stage.name)
    if (restored.length > 0 && state.drift) {
      state.drift = state.drift.filter(entry => !restored.some(entry2 => entry2.stage === entry.stage))
      if (state.drift.length === 0) delete state.drift
    }
    writeState(root, state)
    if (manualSession) releaseSessionView(root, manualSession)
    removeApprovedDraft(root, doc)

    return manualSession
      ? approved(state, manualSession, false, suggestReReview)
      : approved(state, { stage: doc.stage, target: doc.target, docReviewSkipped: doc.docReviewSkipped }, true)
  } catch (error) {
    return blocked(`Не удалось сохранить согласование стадии ${stage.name}: ${(error as Error).message}`)
  }
}
