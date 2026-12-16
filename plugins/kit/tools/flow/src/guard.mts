import { existsSync, readdirSync } from 'node:fs'
import { basename } from 'node:path'
import { renderText } from './format.mts'
import { currentBranch } from './pr.mts'
import { currentStage, ok } from './responses.mts'
import { isValidId, readState, stateDir } from './store.mts'
import { loadTaskLocked } from './task-access.mts'
import type { GuardResponse, ResetNotice, TaskState } from './types.mts'
import { isLive, readAwaiting, readMarker, reviewJobActive, systemProbe, waitTarget } from './waiting.mts'
import type { Marker, Probe } from './waiting.mts'
import type { StageName } from './stages.mts'

export const GUARD_EVENTS = ['session-start', 'stop', 'push', 'pr'] as const

export type GuardEvent = (typeof GUARD_EVENTS)[number]

const GATE_STAGES = ['simplify', 'check', 'local-test', 'review'] as const

const allow = (message?: string): GuardResponse => ({ result: 'guard', decision: 'allow', ...(message ? { message } : {}) })
const deny = (message: string): GuardResponse => ({ result: 'guard', decision: 'deny', message })

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// id задачи входит в имя ветки как отдельный токен без учёта регистра.
export const idMatchesBranch = (id: string, branch: string): boolean => new RegExp(`(?<![a-z0-9])${escape(id.toLowerCase())}(?![a-z0-9])`).test(branch.toLowerCase())

interface OpenTask {
  state?: TaskState
  id: string
  unavailable?: string
  locked?: boolean
  reset?: ResetNotice
}

// Открытая задача ветки. Кандидаты выбираются по именам файлов и читаются независимо: повреждённое состояние чужой задачи
// не отключает защиту. Состояние загружается с инвалидацией, поэтому изменённый после завершения документ возвращает стадии
// в ожидание ещё до проверки «завершена ли задача». При нескольких совпадениях побеждает самый длинный id.
export function openTaskForBranch(root: string, branch: string): OpenTask | undefined {
  const dir = stateDir(root)
  if (!existsSync(dir)) return undefined

  const open: OpenTask[] = []
  for (const name of readdirSync(dir)) {
    const id = basename(name, '.json')
    if (!name.endsWith('.json') || !isValidId(id) || !idMatchesBranch(id, branch)) continue

    let loaded: ReturnType<typeof loadTaskLocked>
    try { loaded = loadTaskLocked({ root, id }) } catch (error) {
      open.push({ id, unavailable: `Не удалось проверить задачу ${id}: ${error instanceof Error ? error.message : String(error)}` })
      continue
    }
    if ('state' in loaded && currentStage(loaded.state) !== null) open.push({ ...loaded, id })
    else if ('response' in loaded && loaded.response.result === 'blocked' && (loaded.response.kind === 'unavailable' || loaded.response.reason.includes('уже обрабатывается'))) open.push({ id, unavailable: loaded.response.reason, locked: loaded.response.reason.includes('уже обрабатывается') })
  }

  return open.sort((left, right) => right.id.length - left.id.length)[0]
}

// Переход привязан к исходному ревью (from) и к показу того же документа и стадии; чужой показ не подходит.
function transitionValid(marker: Marker, state: TaskState, target: string | null): boolean {
  const transition = marker.transition
  if (!transition) return false
  if (target === null || target === transition.from) return true

  const session = state.session
  return target.startsWith('show:') && session?.draft === transition.draft && session.stage === transition.stage
}

// Агент уже ждёт: живой маркер текущей цели (или переход между целями), либо признак «ждём ответа пользователя» при фактически активном задании ревью.
function quietWait(root: string, state: TaskState, probe: Probe): boolean {
  const target = waitTarget(state)
  const marker = readMarker(root, state.id)
  // Маркер действует для текущей цели или для открытого владельцем перехода «ревью → показ» (beginTransition).
  if (marker && isLive(marker, probe) && (marker.target === target || transitionValid(marker, state, target))) return true

  const awaiting = readAwaiting(root, state.id)
  return awaiting !== null && target === `review:${awaiting.job}` && reviewJobActive(root, state)
}

function decide(event: GuardEvent, state: TaskState, current: StageName, stopActive: boolean, quiet: boolean, reset?: ResetNotice): GuardResponse {
  if (event === 'session-start') return allow(renderText(ok(state, reset)))

  if (event === 'stop') {
    if (stopActive || quiet) return allow()
    if (state.session?.status === 'open') return deny(`Документ задачи ${state.id} (стадия ${state.session.stage}) открыт в Plannotator, а решение пользователя приходит только через flow wait. Запустите flow wait одним фоновым вызовом без --timeout и действуйте по ответу; пока он идёт, остановка хода не требует напоминаний. Это относится и к повторной отправке после замечаний. Следующая остановка в этом ходу будет разрешена.`)

    return deny(`Задача ${state.id} не закрыта: текущая стадия ${current}. Продолжите по циклу task-flow (flow status → flow next) либо задайте пользователю вопрос, если нужен его ответ. Следующая остановка в этом ходу будет разрешена.`)
  }

  const pending = GATE_STAGES.filter(name => state.stages.find(stage => stage.name === name)?.status === 'pending')
  if (pending.length === 0) return allow()

  const action = event === 'push' ? 'отправить ветку' : 'создать PR'
  return deny(`Нельзя ${action}: у задачи ${state.id} не закрыты стадии ${pending.join(', ')}. Выполните flow status. Пропуск возможен только через flow skip <стадия> --reason "<причина>".`)
}

// Любой сбой — «разрешено»: хук не должен ломать работу, если flow не смог прочитать состояние.
export function guard({ root, event, branch, stopActive = false, probe = systemProbe }: { root: string; event: GuardEvent; branch?: string; stopActive?: boolean; probe?: Probe }): GuardResponse {
  try {
    const found = openTaskForBranch(root, branch ?? currentBranch(root))
    if (!found) return allow()

    if (found.unavailable) {
      if (event === 'session-start') return allow(found.unavailable)
      if (event === 'stop' && stopActive) return allow()
      // Задачу держит сам переход ожидания (ревью → показ): состояние читается без записи, тихое ожидание остановку не блокирует.
      if (event === 'stop' && found.locked) {
        const held = readState(root, found.id)
        if (held && quietWait(root, held, probe)) return allow()
      }
      return deny(found.unavailable)
    }
    if (!found.state) return allow()

    const quiet = event === 'stop' && quietWait(root, found.state, probe)
    return decide(event, found.state, currentStage(found.state) as StageName, stopActive, quiet, found.reset)
  } catch {
    return allow()
  }
}
