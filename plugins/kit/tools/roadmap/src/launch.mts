import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { assertInside, isInside } from './archive.mts'
import { agentKind, sessionPrompt } from './launch-agent.mts'
import { gitBackend, installedAgents, orcaAvailable, orcaBackend } from './launch-backend.mts'
import type { Backend, Created, WorktreeRequest } from './launch-backend.mts'
import { readLaunchConfig } from './launch-config.mts'
import type { LaunchConfig } from './launch-config.mts'
import { addLaunches, launchesFile, mainCheckout, removeLaunch } from './launches.mts'
import type { Launch } from './launches.mts'
import { parseRoadmap } from './parse.mts'
import { shellArg } from './pick.mts'
import { gitRef } from './source.mts'
import { parseStateText } from './state.mts'
import { statusOf } from './status.mts'
import type { StepStatus } from './status.mts'
import { findOverlaps } from './touches.mts'
import type { Overlap } from './touches.mts'
import { blocked, errorMessage, needsInput, ok } from './types.mts'
import type { CommandResponse, Runner } from './types.mts'

const MAX_STEPS = 3
const TICKET = /^[A-Z][A-Z0-9_]*-\d+$/

export interface LaunchOptions {
  roadmap: string
  ids: string[]
  tickets?: Record<string, string>
  noTicket?: boolean
  backend?: string
  dir?: string
  confirmOverlap?: boolean
  dryRun?: boolean
  config?: LaunchConfig
  run: Runner
  env?: NodeJS.ProcessEnv
  hooks?: { beforeRegistryWrite?(): void }
}

export interface LaunchedStep {
  id: string
  ticket?: string
  branch: string
  path?: string
  backend: 'orca' | 'git'
  session?: string
  command?: string
  prompt: string
}

type LaunchResponse = CommandResponse<{ backend: 'orca' | 'git'; dryRun: boolean; steps: LaunchedStep[]; overlaps: Overlap[]; warnings?: string[] }>

interface Planned { id: string; ticket?: string; branch: string; ticketFromLaunch: boolean; touches: string[] }

// Планы шагов не попадают в git, поэтому новый worktree получает их копией из текущего дерева.
function copyLocalPlans(run: Runner, root: string, worktree: string, roadmap: string, id: string): string[] {
  const state = join(root, 'docs', roadmap, 'roadmap-state.json')
  const parsed = existsSync(state) ? parseStateText(readFileSync(state, 'utf8')) : undefined
  const step = parsed?.kind === 'ok' ? parsed.state.steps.find(candidate => candidate.id === id) : undefined
  if (!step?.stepFolder) return []

  const folder = resolve(root, step.stepFolder)
  return [step.planPath, step.testPlanPath].flatMap(path => {
    if (!path) return []
    const source = resolve(root, path)
    const info = lstatSync(source, { throwIfNoEntry: false })
    if (!info) return []
    if (!isInside(folder, source) || !info.isFile()) return [`Шаг ${id}: ${path} не скопирован, это не обычный файл в папке шага.`]
    // Неигнорируемая копия сделала бы дерево «грязным», и pick в новой сессии отказал бы.
    if (run('git', ['check-ignore', '-q', '--', path], { cwd: worktree }).code !== 0) {
      return [`Шаг ${id}: ${path} не скопирован: в базовой ветке он не в .gitignore. Добавьте строки установщика кита и смержите их.`]
    }
    const target = join(worktree, path)
    assertInside(worktree, dirname(target))
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(source, target)
    return []
  })
}

function reasonFor(step: StepStatus | undefined, id: string): string | undefined {
  if (!step) return `Шаг ${id}: не найден.`
  switch (step.status) {
    case 'closed': return `Шаг ${id}: закрыт.`
    case 'blocked': return `Шаг ${id}: ждёт: ${[...(step.waitingFor ?? []), ...(step.waitingPrs ?? []).map(number => `PR #${number}`)].join(', ')}.`
    case 'stackable': return `Шаг ${id}: стек на PR не поддерживается параллельным запуском.`
    case 'in-flight': return step.local ? `Шаг ${id}: запущен локально в ветке ${step.local.branch}.` : `Шаг ${id}: уже в работе в PR #${step.pr?.number}.`
    default: return undefined
  }
}

function ticketFor({ id, jira, given, noTicket }: { id: string; jira: string | undefined; given: string | undefined; noTicket: boolean }): { ticket?: string; ticketless?: boolean; fromLaunch: boolean; reason?: string } {
  if (given !== undefined) {
    if (!TICKET.test(given)) return { fromLaunch: true, reason: `Шаг ${id}: недопустимый ключ Jira ${given}.` }
    if (jira !== 'TBD') return { fromLaunch: true, reason: `Шаг ${id}: --ticket можно передать только шагу с Jira: TBD.` }
    return { ticket: given, fromLaunch: true }
  }
  if (jira === 'TBD') {
    if (noTicket) return { ticketless: true, fromLaunch: false }
    return { fromLaunch: false, reason: `Шаг ${id}: Jira: TBD. Подготовьте тикет через jira-writer и передайте ключ флагом --ticket ${id}=<КЛЮЧ> либо запустите без тикета флагом --no-ticket.` }
  }
  const ticket = jira ?? (TICKET.test(id) ? id : undefined)
  return ticket ? { ticket, fromLaunch: false } : { fromLaunch: false, reason: `Шаг ${id}: в строке роадмапа нет ключа тикета.` }
}

export function launchSteps(root: string, options: LaunchOptions): LaunchResponse {
  const { roadmap, ids, run } = options
  try {
    if (!roadmap) return blocked('Укажите --roadmap <слаг>.')
    if (!ids.length) return blocked('Укажите идентификаторы шагов через запятую.')
    if (ids.length > MAX_STEPS) return blocked(`За один запуск можно взять не больше ${MAX_STEPS} шагов, указано ${ids.length}.`)
    if (new Set(ids).size !== ids.length) return blocked('Идентификаторы шагов повторяются.')
    const stray = Object.keys(options.tickets ?? {}).filter(id => !ids.includes(id))
    if (stray.length) return blocked(`Ключ --ticket передан для шагов, не входящих в запуск: ${stray.join(', ')}.`)
    if (options.backend !== undefined && options.backend !== 'orca' && options.backend !== 'git') return blocked('--backend: допустимо orca или git.')

    const status = statusOf(root, { slug: roadmap, run, env: options.env, prune: false })
    if (status.result === 'blocked') return status
    if (status.prSync.state === 'skipped') return blocked(`Не удалось получить список открытых PR, запуск отменён: ${status.prSync.reason}`)

    const byId = new Map((status.roadmaps.find(item => item.slug === roadmap)?.steps ?? []).map(step => [step.id, step]))
    const reasons = ids.flatMap(id => reasonFor(byId.get(id), id) ?? [])
    const baseSha = ids.map(id => byId.get(id)?.baseSha).find(Boolean)
    const markdown = baseSha ? gitRef(run, root, baseSha).roadmapText(roadmap) : undefined
    const lines = new Map(parseRoadmap(markdown ?? '').steps.map(step => [step.id, step]))

    const planned: Planned[] = []
    for (const id of ids) {
      if (byId.get(id)?.status !== 'ready') continue
      const line = lines.get(id)
      const resolved = ticketFor({ id, jira: line?.ticket, given: options.tickets?.[id], noTicket: options.noTicket === true })
      if (resolved.reason || (!resolved.ticket && !resolved.ticketless)) {
        reasons.push(resolved.reason ?? `Шаг ${id}: нет ключа тикета.`)
        continue
      }
      planned.push({ id, ticket: resolved.ticket, branch: resolved.ticket ?? `${roadmap}-${id}`, ticketFromLaunch: resolved.fromLaunch, touches: line?.touches ?? [] })
    }
    if (reasons.length) return blocked(reasons.join('\n'))

    const overlaps = findOverlaps(planned.map(({ id, touches }) => ({ id, touches })))
    if (overlaps.length && !options.confirmOverlap) {
      const listed = overlaps.map(overlap => `${overlap.steps.join(' и ')}: ${overlap.path}`).join('; ')
      return needsInput(`Шаги пересекаются по файлам: ${listed}. Запустить всё равно?`, ['Запустить с --confirm-overlap', 'Отменить'])
    }

    const duplicated = planned.filter((step, index) => planned.findIndex(other => other.branch === step.branch) !== index)
    if (duplicated.length) return blocked(duplicated.map(({ id, branch }) => `Шаг ${id}: ключ ${branch} уже использован другим шагом запуска.`).join('\n'))
    const taken = planned.filter(({ branch }) => run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: root }).code === 0)
    if (taken.length) return blocked(taken.map(({ id, branch }) => `Шаг ${id}: ветка ${branch} уже существует.`).join('\n'))

    const config = options.config ?? { ...readLaunchConfig(mainCheckout(run, root)), ...readLaunchConfig(root) }
    const orca = options.backend === 'git' ? false : orcaAvailable(run, root)
    if (options.backend === 'orca' && !orca) return blocked('Orca недоступна: проверьте, что приложение запущено и репозиторий добавлен в Orca.')
    const useOrca = options.backend === 'orca' || (options.backend === undefined && orca)
    if (useOrca && !config.agent) {
      return needsInput('Какого агента запускать в сессиях Orca? Запишите выбор в ключ launch.agent файла .claude/dev-conventions.local.json и повторите запуск.', installedAgents(run, root))
    }
    const agent = config.agent ?? 'claude'
    const backend = useOrca ? orcaBackend({ run, root, agent }) : gitBackend({ run, root, dir: options.dir })
    const busy = planned.flatMap(({ id }) => {
      const path = backend.plannedPath({ roadmap, id })
      return path && existsSync(path) ? [`Шаг ${id}: каталог ${path} уже существует.`] : []
    })
    if (busy.length) return blocked(busy.join('\n'))

    const requests: WorktreeRequest[] = planned.map(step => ({
      roadmap, id: step.id, branch: step.branch, ticket: step.ticket, base: status.default,
      prompt: sessionPrompt({ roadmap, id: step.id, agent, ticket: step.ticket, ticketFromLaunch: step.ticketFromLaunch }),
    }))
    const describe = (request: WorktreeRequest, created?: Created): LaunchedStep => {
      const path = created?.path ?? backend.plannedPath(request)
      return {
        id: request.id, ticket: request.ticket, branch: request.branch, backend: backend.name, prompt: request.prompt,
        ...(path && { path }),
        ...(created?.session && { session: created.session }),
        ...(backend.name === 'git' && path && { command: `cd ${shellArg(path)} && ${agentKind(agent) === 'plain' ? 'opencode' : agent} ${shellArg(request.prompt)}` }),
      }
    }
    if (options.dryRun) return ok({ backend: backend.name, dryRun: true, steps: requests.map(request => describe(request)), overlaps })

    type Entry = { request: WorktreeRequest; result: Created }
    const created: Entry[] = []
    const published: string[] = []
    const warnings: string[] = []
    const file = launchesFile(run, root)
    try {
      for (const request of requests) {
        const result = createStep(backend, request)
        created.push({ request, result })
        verify(request, result)
        warnings.push(...copyLocalPlans(run, root, result.path, roadmap, request.id))
      }
      const launchedAt = new Date().toISOString()
      const entries: Launch[] = created.map(({ request, result }) => ({ roadmap, id: request.id, branch: result.branch, path: result.path, backend: backend.name, launchedAt }))
      addLaunches(file, entries, { beforeWrite: options.hooks?.beforeRegistryWrite })
      published.push(...created.map(({ request }) => request.id))
    } catch (error) {
      return blocked([errorMessage(error), ...rollback(backend, file, roadmap, created, published)].join('\n'))
    }

    const sessions = new Map<string, string>()
    for (const [index, { request, result }] of created.entries()) {
      if (!backend.start) break
      const started = backend.start(request, result)
      if (started.session) {
        sessions.set(request.id, started.session)
        continue
      }
      const failed = created.slice(index)
      const leftovers = rollback(backend, file, roadmap, failed, published)
      const running = created.slice(0, index).map(({ request: item }) => item.id)
      return blocked([
        `Шаг ${request.id}: ${started.failure ?? 'агент не запущен'}. Запущены: ${running.join(', ') || 'нет'}; откатаны: ${failed.map(({ request: item }) => item.id).join(', ')}.`,
        ...leftovers,
      ].join('\n'))
    }
    return ok({ backend: backend.name, dryRun: false, steps: created.map(({ request, result }) => describe(request, { ...result, session: sessions.get(request.id) })), overlaps, ...(warnings.length ? { warnings } : {}) })
  } catch (error) {
    return blocked(errorMessage(error))
  }
}

function verify(request: WorktreeRequest, created: Created): void {
  if (created.failure) throw new Error(`Шаг ${request.id}: ${created.failure}.`)
  if (created.branch !== request.branch) throw new Error(`Шаг ${request.id}: создана ветка ${created.branch} вместо ${request.branch}.`)
  if (!existsSync(created.path)) throw new Error(`Шаг ${request.id}: каталог worktree ${created.path} не создан.`)
}

function createStep(backend: Backend, request: WorktreeRequest): Created {
  try {
    return backend.create(request)
  } catch (error) {
    throw new Error(`Шаг ${request.id}: ${errorMessage(error)}`)
  }
}

function dropRecord(file: string, roadmap: string, id: string): string[] {
  try {
    removeLaunch(file, roadmap, id)
    return []
  } catch (error) {
    return [`Не удалось снять запись запуска шага ${id}: ${errorMessage(error)}`]
  }
}

function rollback(backend: Backend, file: string, roadmap: string, entries: { request: WorktreeRequest; result: Created }[], published: string[]): string[] {
  return [...entries].reverse().flatMap(({ request, result }) => [
    ...(published.includes(request.id) ? dropRecord(file, roadmap, request.id) : []),
    ...backend.remove({ path: result.path, requested: request.branch, actual: result.branch }),
  ])
}

export function forgetLaunch(root: string, { roadmap, id, run }: { roadmap: string; id: string; run: Runner }): CommandResponse<{ forgotten: string }> {
  try {
    if (!roadmap) return blocked('Укажите --roadmap <слаг>.')
    const removed = removeLaunch(launchesFile(run, root), roadmap, id)
    return removed ? ok({ forgotten: id }) : blocked(`Для шага ${id} роадмапа «${roadmap}» нет записи запуска.`)
  } catch (error) {
    return blocked(errorMessage(error))
  }
}
