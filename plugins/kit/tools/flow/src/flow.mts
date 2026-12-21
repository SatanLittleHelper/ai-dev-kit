import { isAbsolute, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { applyDecision, decisionOf } from './decision.mts'
import { syncBlock } from './drift.mts'
import { fileHash, repoRelative } from './evidence.mts'
import { mark } from './history.mts'
import { releaseSessionView } from './plan-review.mts'
import { blocked, currentStage, ok } from './responses.mts'
import { DOCUMENT_STAGES, TASK_TYPES, stageNamesFor } from './stages.mts'
import { activeStages, adoptParallelRoute, prerequisites } from './parallel/route.mts'
import { recoveryNote } from './parallel/recovery.mts'
import type { StageName, TaskType } from './stages.mts'
import { CorruptedState, isValidId, readState, writeState } from './store.mts'
import { loadTask, selectTask, withTaskLock } from './task-access.mts'
import { resolveTrackedTicket } from './ticket.mts'
import type { BlockedResponse, FlowResponse, ResetNotice, Stage, TaskState } from './types.mts'

const isValidStepDir = (dir: string): boolean => dir !== '' && !isAbsolute(dir) && !dir.split(/[\\/]/).includes('..')

export function startTask({ root, id, noTracker = false, stepDir, type, reason }: { root: string; id?: string; noTracker?: boolean; stepDir?: string; type?: string; reason?: string }): FlowResponse {
  const selected = noTracker ? { key: id?.trim(), jiraInstance: undefined } : resolveTrackedTicket(root, id)
  if ('result' in selected) return selected
  const { key: taskId, jiraInstance } = selected
  if (type !== undefined && !(TASK_TYPES as readonly string[]).includes(type)) return blocked(`--type принимает: ${TASK_TYPES.join(', ')}.`)
  const why = reason?.trim()
  if (type === 'quick' && !why) return blocked('Для --type quick нужен --reason: почему задача простая и что пользователь согласился на лёгкий маршрут.')
  if (type === 'quick' && stepDir !== undefined) return blocked('Маршрут quick не поддерживает --step-dir: закрытие шага роадмапа требует спеки, плана и тест-плана.')
  if (!taskId) return blocked('id не указан. Использование: flow start <id>.')
  if (!isValidId(taskId)) return blocked(`Недопустимый id «${taskId}»: допустимы латинские буквы, цифры, точка, дефис и подчёркивание.`)

  const dir = stepDir?.trim().replace(/\/+$/, '')
  if (dir !== undefined && !isValidStepDir(dir)) return blocked(`Недопустимый --step-dir «${stepDir}»: нужен относительный путь внутри репозитория.`)

  try {
    if (readState(root, taskId)) return blocked(`Задача ${taskId} уже начата.`)
  } catch (error) {
    if (error instanceof CorruptedState) return blocked(error.message)
    throw error
  }

  // Стадия ticket закрыта сразу: id задачи известен по определению.
  const initial = (name: StageName): Stage => {
    if (name === 'ticket') return { name, status: 'done', evidence: taskId }
    if (name === 'in-progress' && noTracker) return { name, status: 'skipped', reason: 'no-tracker' }
    return { name, status: 'pending' }
  }

  const state: TaskState = {
    id: taskId,
    ...(type ? { type: type as TaskType } : {}),
    ...((!type || type === 'quick') && !noTracker ? { detectType: true as const } : {}),
    ...(!noTracker ? { tracker: 'jira' as const } : {}),
    ...(jiraInstance ? { jiraInstance } : {}),
    ...(dir ? { stepDir: dir } : {}),
    stages: stageNamesFor(type as TaskType | undefined).map(initial),
  }
  if (!state.detectType && state.type !== 'bug' && state.type !== 'quick') adoptParallelRoute(state)
  mark(state, 'start', undefined, undefined, type === 'quick' ? why : undefined)
  writeState(root, state)

  return ok(state)
}

export function getStatus({ root, id }: { root: string; id?: string }): FlowResponse {
  const loaded = selectTask({ root, id })
  if (!('state' in loaded)) return loaded.response
  return withTaskLock(root, loaded.state.id, () => {
    const fresh = loadTask({ root, id: loaded.state.id })
    if (!('state' in fresh)) return fresh.response
    const response = ok(fresh.state, fresh.reset)
    const note = fresh.state.route === 'parallel' ? recoveryNote(root, fresh.state) : undefined
    return note ? { ...response, instruction: note } : response
  })
}

// Общая проверка для закрытия и пропуска: стадия существует, ожидает и является текущей.
export function selectStage(state: TaskState, stage: string): Stage | BlockedResponse {
  const target = state.stages.find(candidate => candidate.name === stage)
  if (!target) return blocked(`Неизвестная стадия «${stage}». Допустимые: ${state.stages.map(candidate => candidate.name).join(', ')}.`)

  if (target.status !== 'pending') return blocked(`Стадия ${target.name} уже ${target.status === 'done' ? 'закрыта' : 'пропущена'}.`)

  if (state.route === 'parallel') {
    if (activeStages(state).includes(target.name)) return target
    const waiting = prerequisites(target.name).filter(name => state.stages.find(stage => stage.name === name)?.status === 'pending')
    return blocked(`Сначала завершите стадии ${waiting.join(', ')}: стадия ${target.name} ждёт их.`)
  }

  const current = currentStage(state)
  if (current !== target.name) return blocked(`Сначала завершите стадию ${current}: стадия ${target.name} идёт позже.`)

  return target
}

export function closeStage({ root, id, stage, evidence, cwd }: { root: string; stage: string; id?: string; evidence?: string; cwd?: string }): FlowResponse {
  const selected = selectTask({ root, id })
  if (!('state' in selected)) return selected.response
  return withTaskLock(root, selected.state.id, () => closeStageLocked({ root, id: selected.state.id, stage, evidence, cwd }))
}

export function closeStageLocked({ root, id, stage, evidence, cwd }: { root: string; stage: string; id?: string; evidence?: string; cwd?: string }): FlowResponse {
  const loaded = loadTask({ root, id })
  if (!('state' in loaded)) return loaded.response

  const { state, reset } = loaded
  const target = selectStage(state, stage)
  if ('result' in target) return target

  const proof = evidence?.trim()
  if (!proof) return blocked(`Для закрытия стадии ${target.name} нужно доказательство.`)

  const stored = cwd === undefined ? proof : repoRelative(root, cwd, proof)
  if (stored === null) return blocked(`Путь доказательства вне репозитория: ${proof}.`)

  if (DOCUMENT_STAGES.has(target.name)) {
    const hash = fileHash(root, stored)
    if (hash === null) return blocked(`Файл не найден: ${proof}.`)

    target.hash = hash
  }

  target.status = 'done'
  mark(state, 'done', target.name)
  target.evidence = stored
  writeState(root, state)

  return ok(state, reset)
}


export function skipStage({ root, id, stage, reason }: { root: string; stage: string; id?: string; reason?: string }): FlowResponse {
  const loaded = selectTask({ root, id })
  if (!('state' in loaded)) return loaded.response

  const task = loaded.state.id
  return withTaskLock(root, task, () => skip(root, task, stage, reason, loaded.reset))
}

function skip(root: string, id: string, stage: string, reason?: string, priorReset?: ResetNotice): FlowResponse {
  const loaded = loadTask({ root, id })
  if (!('state' in loaded)) return loaded.response

  const { state, reset } = loaded
  const unsynced = syncBlock(state)
  if (unsynced) return unsynced
  const target = selectStage(state, stage)
  if ('result' in target) return target

  const why = reason?.trim()
  if (!why) return blocked(`Для пропуска стадии ${target.name} нужна причина.`)
  if (state.route === 'parallel' && target.name === 'tests') return blocked('На маршруте parallel стадию tests пропускать нельзя: без результата ветки общий прогон не пройти. Закройте стадию командой flow done tests с файлом-итогом, даже если новых тестов нет.')
  if (state.route === 'parallel' && target.name === 'test-plan' && /^combined/.test(why)) return blocked('На маршруте parallel тестовая ветка отдельная: объединённый план не применяется. Виды проверок общего прогона определяются карточками согласованного тест-плана.')

  // Ранее согласованный документ остаётся защищённым от последующих изменений.
  const approved = DOCUMENT_STAGES.has(target.name) ? /^approved:\s*(\S+)/.exec(why)?.[1] : undefined
  if (approved !== undefined) {
    const rel = repoRelative(root, root, approved)
    const hash = rel === null ? null : fileHash(root, rel)
    if (rel === null || hash === null) return blocked(`Файл согласованного документа не найден: ${approved}.`)
    target.evidence = rel
    target.hash = hash
  }

  target.status = 'skipped'
  mark(state, 'skip', target.name)
  target.reason = why
  if (target.name === 'diagnosis') {
    // Без согласованного решения баг считается исправляемым кодом.
    state.decision = (target.evidence ? decisionOf(readFileSync(join(root, target.evidence), 'utf8')) : undefined) ?? 'fix'
    applyDecision(state)
  }
  if (target.name === state.session?.stage) {
    releaseSessionView(root, state.session)
    delete state.session
  }
  writeState(root, state)

  return ok(state, reset ?? priorReset)
}
