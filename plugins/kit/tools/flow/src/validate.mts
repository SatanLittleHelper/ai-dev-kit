import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { duplicateProblems } from './duplicate-check.mts'
import { repoRelative } from './evidence.mts'
import { testPlanMode } from './next.mts'
import { draftPath } from './paths.mts'
import { IMPLEMENTATION_LABEL, selectPlanBlocks } from './plan-review.mts'
import { blocked, currentStage } from './responses.mts'
import { isDocumentStage } from './stages.mts'
import { loadTask, selectTask, withTaskLock } from './task-access.mts'
import { validateDocument } from './validators/index.mts'
import type { FlowResponse } from './types.mts'

export function validateDraft(options: { root: string; id?: string; draft?: string; cwd?: string }): FlowResponse {
  const selected = selectTask({ root: options.root, id: options.id })
  if (!('state' in selected)) return selected.response
  return withTaskLock(options.root, selected.state.id, () => validateDraftLocked({ ...options, id: selected.state.id }))
}

export function validateDraftLocked({ root, id, draft, cwd }: { root: string; id?: string; draft?: string; cwd?: string }): FlowResponse {
  const loaded = loadTask({ root, id })
  if (!('state' in loaded)) return loaded.response

  const { state, reset } = loaded
  const stage = currentStage(state)
  if (stage === null) return blocked(`Задача ${state.id} завершена: проверять нечего.`)
  if (!isDocumentStage(stage)) return blocked(`Стадия ${stage} не имеет проверяемого документа: проверка поддерживается для spec, test-plan, plan и diagnosis.`)

  let path = draftPath(root, state, stage)
  if (draft) {
    const rel = repoRelative(root, cwd ?? root, draft)
    if (rel === null) return blocked(`Путь черновика вне репозитория: ${draft}.`)
    path = resolve(root, rel)
  }
  if (repoRelative(root, root, path) === null) return blocked(`Путь черновика вне репозитория: ${path}.`)
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return blocked(`Черновик не найден: ${path}.`)

  // У бага нет стадии test-plan: кейс регрессии описан в диагнозе.
  const testPlan = testPlanMode(state)
  let testPlanText: string | undefined
  if (stage === 'plan' && testPlan.mode === 'separate') {
    const testPlanFile = resolve(root, testPlan.path)
    try {
      testPlanText = readFileSync(testPlanFile, 'utf8')
    } catch {
      testPlanText = undefined
    }
  }

  const markdown = readFileSync(path, 'utf8')
  const { problems, taskCount } = validateDocument(stage, markdown, { testPlan, testPlanText })
  if (stage === 'plan') {
    try {
      selectPlanBlocks(markdown, [IMPLEMENTATION_LABEL])
    } catch (error) {
      problems.push(`Ошибка разметки плана: ${error instanceof Error ? error.message : String(error)}.`)
    }
  }
  problems.push(...duplicateProblems(root, state, stage, markdown))
  if (problems.length > 0) return blocked(`Документ ${path} не прошёл проверку: ${problems.join(' ')}`)

  return { result: 'ok', task: state.id, stage, valid: true, ...(taskCount === undefined ? {} : { taskCount }), ...(reset ? { reset } : {}) }
}
