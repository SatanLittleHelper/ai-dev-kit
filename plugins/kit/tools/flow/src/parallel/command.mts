import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadDevConventions, section } from '../../../sidecar/src/config.mts'
import type { ParsedArgs } from '../../cli/args.mts'
import { fileHash } from '../evidence.mts'
import { restartLocked } from '../restart.mts'
import { blocked, ok } from '../responses.mts'
import { evidenceFile } from '../stage-work.mts'
import { writeState } from '../store.mts'
import { loadTask, selectTask, withTaskLock } from '../task-access.mts'
import type { FlowResponse, TaskState } from '../types.mts'
import { restoreUnaffected } from './basis.mts'
import { parallelOf, recordBranchResult, requestContract, revalidate, startBranches } from './branches.mts'
import { markFixed } from './failures.mts'
import { RUN_KINDS, kindsOf, requiredKinds } from './kinds.mts'
import { beginRun, executeEntry, finishRun, mergedStateId, runVerdict } from './merged-run.mts'
import type { Exec } from './merged-run.mts'
import { infrastructureProblem } from './preparation.mts'
import { recordBase, recover, sealArtifact } from './recovery.mts'
import type { Branch, ParallelState, RunKind } from './types.mts'
import { currentVersions } from './versions.mts'

const KINDS = RUN_KINDS
const isBranch = (value: unknown): value is Branch => value === 'implement' || value === 'tests'
const isKind = (value: unknown): value is RunKind => KINDS.includes(value as RunKind)

export interface ParallelParams { root: string; id?: string; positional: string[]; args: ParsedArgs; exec: Exec; git: (args: string[]) => string; now: Date }

// Разбор «unit=<команда>,e2e=<команда>»: вид и команда через первый «=».
const parseCommands = (text?: string): Partial<Record<RunKind, string>> =>
  Object.fromEntries((text ?? '').split(',').map(part => [part.slice(0, part.indexOf('=')).trim(), part.slice(part.indexOf('=') + 1).trim()]).filter(([kind, command]) => isKind(kind) && command))

// Команды видов тестов: флаг --commands имеет приоритет над testing.commands из dev-conventions проекта.
const declaredCommands = (root: string, flag?: string): Partial<Record<RunKind, string>> => {
  if (flag?.trim()) return parseCommands(flag)
  const { commands } = section(loadDevConventions(root), 'testing') as { commands?: Record<string, unknown> }
  return Object.fromEntries(Object.entries(commands ?? {}).filter(([kind, command]) => isKind(kind) && typeof command === 'string' && command.trim()).map(([kind, command]) => [kind, (command as string).trim()]))
}

// Вид, не требуемый согласованным тест-планом, не принимается ни в запись результата, ни в повтор после исправления.
const unrequired = (root: string, state: TaskState, kind: RunKind): FlowResponse | null => {
  const required = requiredKinds(root, state)
  if (required === null) return blocked('Нет согласованного тест-плана: требуемые виды проверок неизвестны.')
  return required.includes(kind) ? null : blocked(`Вид ${kind} не требуется тест-планом. Требуются: ${required.join(', ') || 'нет'}.`)
}

export function parallelCommand(params: ParallelParams): FlowResponse {
  const { root, id, positional, args } = params
  const [sub, first] = positional
  // reapprove вызывает restartLocked под собственной блокировкой, поэтому обрабатывается отдельно.
  if (sub === 'reapprove') return reapprove(params)

  const selected = selectTask({ root, id })
  if (!('state' in selected)) return selected.response
  return withTaskLock(root, selected.state.id, () => {
    const loaded = loadTask({ root, id: selected.state.id })
    if (!('state' in loaded)) return loaded.response
    const { state } = loaded
    if (state.route !== 'parallel') return blocked('Команда parallel доступна только на маршруте parallel.')
    const save = (): FlowResponse => { writeState(root, state); return { ...ok(state), parallel: state.parallel } as FlowResponse }
    const stage = (name: string) => state.stages.find(candidate => candidate.name === name)
    const parallel = parallelOf(state)
    // Согласованный документ: закрыт либо пропущен с записанным согласованным файлом (skip с «approved:»).
    const settled = (name: string): boolean => { const found = stage(name); return found?.status === 'done' || (found?.status === 'skipped' && Boolean(found.evidence)) }

    switch (sub) {
      case 'status': return { ...ok(state), parallel: state.parallel, requiredKinds: requiredKinds(root, state) } as FlowResponse
      case 'start': {
        if (!isBranch(first)) return blocked('Укажите ветку: start implement|tests.')
        if (!settled('plan')) return blocked('Ветки открываются после согласования плана реализации.')
        if (first === 'tests') {
          const testPlan = stage('test-plan')
          if (!settled('test-plan') || !testPlan?.evidence) return blocked('Ветка тестирования ждёт согласованного тест-плана.')
          parallel.commands = declaredCommands(root, args.commands)
          // Уровень доступен, если команда объявлена и её исполняемый файл находится в окружении.
          const available = Object.fromEntries(KINDS.map(kind => [kind, Boolean(parallel.commands?.[kind]) && params.exec(`command -v ${parallel.commands![kind]!.split(/\s+/)[0]}`, root).code === 0]))
          const problem = infrastructureProblem(kindsOf(readFileSync(join(root, testPlan.evidence), 'utf8')), available)
          if (problem) return blocked(problem)
        }
        startBranches(state, first)
        recordBase(state, parallel.baseRevision ?? params.git(['rev-parse', 'HEAD']))
        return save()
      }
      case 'result': {
        if (!isBranch(first)) return blocked('Укажите ветку: result implement|tests --id <id>.')
        if (!args.id?.trim()) return blocked('Нужен --id результата ветки.')
        const closed = stage(first)
        if (closed?.status !== 'done') return blocked(`Стадия ${first} не закрыта: результат ветки фиксируется после flow done ${first}.`)
        try { sealArtifact(root, state, first, closed.evidence ?? evidenceFile(state.id, first)) } catch (error) { return blocked((error as Error).message) }
        recordBranchResult(state, first, args.id.trim())
        return save()
      }
      case 'revalidate': {
        if (!isBranch(first) || !args.reason?.trim()) return blocked('Нужны ветка и описание проверки: revalidate implement|tests --reason <проверка>.')
        const artifact = parallel.artifacts?.[first]
        if (!artifact || fileHash(root, artifact.path) !== artifact.hash) return blocked('Артефакт ветки изменён или отсутствует: зафиксируйте результат заново (flow parallel result).')
        const result = revalidate(state, first, { checkedAgainst: currentVersions(state) })
        return result.ok ? save() : blocked(result.reason!)
      }
      case 'contract': {
        if (!isBranch(args.branch) || !args.what?.trim()) return blocked('Нужны --branch implement|tests и --what <описание>.')
        requestContract(state, args.branch, args.what.trim())
        return save()
      }
      case 'fix': {
        if (!isKind(first) || !parallel.run) return blocked('Нужен вид проверки и начатый общий прогон: fix <вид, требуемый тест-планом>.')
        const rejectedFix = unrequired(root, state, first)
        if (rejectedFix) return rejectedFix
        markFixed(state, first)
        return save()
      }
      case 'run': return runSub({ ...params, state, first, parallel, save })
      default: return blocked('Подкоманды parallel: status, start, result, revalidate, contract, run, fix, reapprove.')
    }
  })
}

function runSub({ root, args, exec, git, state, first, parallel, save }: ParallelParams & { state: TaskState; first?: string; parallel: ParallelState; save: () => FlowResponse }): FlowResponse {
  switch (first) {
    case 'begin': {
      if (!args.id?.trim()) return blocked('Нужен --id прогона.')
      const integrity = recover(root, state)
      if (integrity.problems.length) { writeState(root, state); return blocked(integrity.problems.join(' ')) }
      const invalid = (['implement', 'tests'] as const).filter(branch => !parallel.branches[branch].result?.valid)
      if (invalid.length) return blocked(`Нет действительного результата ветки: ${invalid.join(', ')}. Зафиксируйте или перепроверьте его.`)
      beginRun(state, args.id.trim(), mergedStateId(root, git))
      return save()
    }
    case 'entry': {
      if (!parallel.run || parallel.run.finished) return blocked('Нет начатого прогона: выполните run begin.')
      if (!isKind(args.kind) || !args.runCommand?.trim()) return blocked('Нужны --kind и --command.')
      const rejectedEntry = unrequired(root, state, args.kind)
      if (rejectedEntry) return rejectedEntry
      const declared = parallel.commands?.[args.kind]
      if (declared !== args.runCommand.trim()) return blocked(`Команда вида ${args.kind} не совпадает с объявленной при start tests: «${declared ?? 'не объявлена'}».`)
      executeEntry(state, { kind: args.kind, command: declared, skip: args.skip, unavailable: args.unavailable }, exec, root)
      return save()
    }
    case 'finish': {
      if (!parallel.run) return blocked('Нет начатого прогона.')
      if (parallel.run.state !== mergedStateId(root, git)) return blocked('Объединённое состояние изменилось во время прогона: начните прогон заново.')
      finishRun(state)
      return save()
    }
    case 'verdict': return { result: 'ok', ...runVerdict(state, requiredKinds(root, state), mergedStateId(root, git)) } as unknown as FlowResponse
    default: return blocked('Подкоманды run: begin, entry, finish, verdict.')
  }
}

// Повторное согласование: все входы проверяются до изменений; выбор, сброс затронутого плана и запись проверки незатронутого — под одной блокировкой на свежем состоянии.
function reapprove(params: ParallelParams): FlowResponse {
  const { root, id, positional, args, now } = params
  const [, plan] = positional
  if (plan !== 'plan' && plan !== 'test-plan') return blocked('Укажите план: reapprove plan|test-plan --reason <причина> --what <проверка незатронутого плана>.')
  if (!args.reason?.trim() || !args.what?.trim()) return blocked('Нужны --reason (почему план затронут) и --what (записанная проверка соответствия незатронутого плана).')
  const selected = selectTask({ root, id })
  if (!('state' in selected)) return selected.response
  return withTaskLock(root, selected.state.id, () => {
    const loaded = loadTask({ root, id: selected.state.id })
    if (!('state' in loaded)) return loaded.response
    if (loaded.state.route !== 'parallel') return blocked('Команда parallel доступна только на маршруте parallel.')
    if (loaded.state.stages.find(stage => stage.name === plan)?.status !== 'done') return blocked(`План ${plan} не согласован: перезапускать нечего.`)
    const restarted = restartLocked(root, loaded.state.id, plan, args.reason, now)
    if (restarted.result !== 'ok') return restarted
    const fresh = loadTask({ root, id: loaded.state.id })
    if (!('state' in fresh)) return fresh.response
    restoreUnaffected(fresh.state, [plan], args.what)
    writeState(root, fresh.state)
    return { ...ok(fresh.state), parallel: fresh.state.parallel } as FlowResponse
  })
}
