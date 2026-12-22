import { lookupPr, parsePrUrl, canonicalPrUrl, currentBranch, githubRepo } from './pr.mts'
import type { PrInfo, PrLookup } from './pr.mts'
import { runJiraTransition, transitionToReview } from './jira-transition.mts'
import type { JiraTransition } from './jira-transition.mts'
import type { BlockedResponse, FlowResponse, Stage, TaskState } from './types.mts'
import { readFileSync, rmSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileHash, repoRelative } from './evidence.mts'
import { closeStageLocked, selectStage } from './flow.mts'
import { syncBlock } from './drift.mts'
import { blocked, ok } from './responses.mts'
import { closeCommand, roadmapStep } from './roadmap-sync.mts'
import { defaultGit } from './parallel/git.mts'
import { requiredKinds } from './parallel/kinds.mts'
import { mergedStateId, runVerdict } from './parallel/merged-run.mts'
import { recover } from './parallel/recovery.mts'
import { isAgentStage } from './stages.mts'
import { readState, writeState } from './store.mts'
import { loadTask, selectTask, withTaskLock } from './task-access.mts'

export interface DoneOptions {
  root: string
  cwd: string
  id?: string
  stage: string
  evidence?: string
  prLookup?: PrLookup
  jiraTransition?: JiraTransition
  noDryRun?: boolean
  git?: (args: string[]) => string
}

export function doneStage(options: DoneOptions): FlowResponse {
  const loaded = selectTask({ root: options.root, id: options.id })
  if (!('state' in loaded)) return loaded.response

  const task = loaded.state.id
  return withTaskLock(options.root, task, () => done({ ...options, id: task }))
}

function done({ root, cwd, id, stage, evidence, prLookup, jiraTransition, noDryRun, git }: DoneOptions & { id: string }): FlowResponse {
  const loaded = loadTask({ root, id })
  if (!('state' in loaded)) return loaded.response

  const { state } = loaded
  const unsynced = syncBlock(state)
  if (unsynced) return unsynced
  if (!state.stages.some(candidate => candidate.name === stage)) return blocked(`Неизвестная стадия «${stage}». Допустимые: ${state.stages.map(candidate => candidate.name).join(', ')}.`)
  if (stage === 'pr') return donePr({ root, id, state, evidence, prLookup: prLookup ?? lookupPr, jiraTransition: jiraTransition ?? runJiraTransition, noDryRun: noDryRun ?? false })
  if (!isAgentStage(stage as never)) return blocked(`Стадия ${stage} закрывается не командой done: документы и ревью кода — через flow submit и flow wait, остальное — через flow next.`)
  if (stage === 'implement' && !state.method) return blocked('Сначала выберите метод реализации: flow next --method <метод>.')
  if (stage === 'merge' && state.route === 'parallel') {
    const verdict = runVerdict(state, requiredKinds(root, state), mergedStateId(root, git ?? defaultGit(root)))
    if (!verdict.success) return blocked(`Общий прогон не успешен: ${verdict.problems.join(' ')}`)
    // Целостность артефактов и версии результатов проверяются перед закрытием: недействительный результат блокирует переход.
    const integrity = recover(root, state)
    if (integrity.problems.length) {
      writeState(root, state)
      return blocked(`Результаты веток недействительны: ${integrity.problems.join(' ')}`)
    }
    const invalid = (['implement', 'tests'] as const).filter(branch => !state.parallel?.branches[branch].result?.valid)
    if (invalid.length) return blocked(`Нет действительного результата ветки: ${invalid.join(', ')}.`)
  }

  const proof = evidence?.trim()
  if (!proof) return blocked(`Для закрытия стадии ${stage} нужно доказательство.`)

  const rel = repoRelative(root, cwd, proof)
  if (rel === null) return blocked(`Путь доказательства вне репозитория: ${proof}.`)

  const file = resolve(root, rel)
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return blocked(`Файл доказательства не найден: ${proof}.`)
  if (readFileSync(file, 'utf8').trim() === '') return blocked(`Файл доказательства пуст: ${proof}.`)

  return closeStageLocked({ root, id, stage, evidence: proof, cwd })
}

function donePr({ root, id, state, evidence, prLookup, jiraTransition, noDryRun }: { root: string; id: string; state: TaskState; evidence?: string; prLookup: PrLookup; jiraTransition: JiraTransition; noDryRun: boolean }): FlowResponse {
  const proof = evidence?.trim()
  if (!proof) return blocked('Для закрытия стадии pr нужен URL pull request.')

  const number = parsePrUrl(proof)
  if (number === null) return blocked('Для стадии pr ожидается URL pull request вида https://<хост>/<владелец>/<репозиторий>/pulls/<номер>.')

  const skipped = state.stages.find(stage => stage.name === 'pr' && stage.status === 'skipped')
  if (skipped) return recoverPr({ root, id, state, target: skipped, proof, number, prLookup })

  const target = selectStage(state, 'pr')
  if ('result' in target) return target

  const unclosed = openRoadmapStep(root, state)
  if (unclosed) return unclosed

  const found = confirmPr({ root, number, proof, prLookup, stateProblem: pr => pr.state !== 'open' || pr.merged ? `PR ${proof} не открыт.` : null })
  if ('result' in found) return found
  const branch = currentBranch(root)
  if (found.headRef !== branch) return blocked(`PR ${proof} создан из другой ветки («${found.headRef}»), а текущая ветка — «${branch}».`)

  const failure = transitionToReview({ root, state, run: jiraTransition, noDryRun })
  if (failure) return failure

  const closed = closeStageLocked({ root, id, stage: 'pr', evidence: proof })
  if (closed.result === 'ok') removeTaskDocuments(root, id)

  return closed
}

// Документы одиночной задачи живут до создания PR. Изменённый после согласования файл не удаляется.
function removeTaskDocuments(root: string, id: string): void {
  const state = readState(root, id)
  if (!state || state.stepDir) return

  const removed = state.stages.filter(stage => stage.status === 'done' && ['spec', 'test-plan', 'plan'].includes(stage.name)
    && stage.evidence && stage.hash && fileHash(root, stage.evidence) === stage.hash)
  if (removed.length === 0) return

  // Отметка пишется до удаления: прерванный вызов не оставит задачу с «пропавшим» документом.
  for (const stage of removed) stage.removed = stage.hash
  writeState(root, state)
  for (const stage of removed) rmSync(resolve(root, stage.evidence!), { force: true })
}

// Общие проверки PR для закрытия и восстановления: различается только требование к состоянию PR.
function confirmPr({ root, number, proof, prLookup, stateProblem }: { root: string; number: number; proof: string; prLookup: PrLookup; stateProblem: (pr: PrInfo) => string | null }): PrInfo | BlockedResponse {
  const found = prLookup(root, number)
  if ('error' in found) return blocked(`PR ${proof} не подтверждён: ${found.error}`)
  const problem = stateProblem(found)
  if (problem) return blocked(problem)
  if (canonicalPrUrl(found.url) !== canonicalPrUrl(proof)) return blocked(`Адрес PR в репозитории («${found.url}») не совпадает с переданным ${proof}.`)
  if (found.fromFork) return blocked(`PR ${proof} создан из форка: нужен PR из ветки этого репозитория.`)
  return found
}

function openRoadmapStep(root: string, state: TaskState): FlowResponse | null {
  const roadmap = roadmapStep(root, state)
  if (!roadmap.found || roadmap.status === 'closed') return null

  const command = closeCommand(root, state, roadmap)
  const closing = command ? `Выполните: ${command}` : 'Закройте его по правилам skill roadmap'
  return blocked(`Шаг роадмапа ${roadmap.id} (${roadmap.folder}) ещё не закрыт: статус «${roadmap.status ?? 'не задан'}». ${closing} и повторите flow done pr --evidence <URL PR>.`)
}

// URL берётся из причины целиком: обрезанный до номера адрес с суффиксом или лишним сегментом не считается записанным.
const reasonPrUrls = (reason: string): string[] =>
  [...new Set((reason.match(/[a-z]+:\/\/(?:(?!\)[,;]?\[)\S)+/gi) ?? [])
    .map(url => url.replace(/[)\]>»"'`;,.:]+$/, ''))
    .filter(url => parsePrUrl(url) !== null)
    .map(canonicalPrUrl))]

// Ручное подтверждение пропущенной стадии: связь задачи и PR берётся из причины пропуска, ветка, Jira и метка времени не участвуют.
function recoverPr({ root, id, state, target, proof, number, prLookup }: { root: string; id: string; state: TaskState; target: Stage; proof: string; number: number; prLookup: PrLookup }): FlowResponse {
  if (!githubRepo(root)) return blocked('Пропущенную стадию pr можно восстановить только при origin на github.com.')

  const recorded = reasonPrUrls(target.reason ?? '')
  if (recorded.length !== 1) return blocked('Восстановить стадию pr нельзя: в причине пропуска должен быть ровно один URL pull request.')
  if (recorded[0] !== canonicalPrUrl(proof)) return blocked(`PR ${proof} не совпадает с URL из причины пропуска (${recorded[0]}).`)

  const unclosed = openRoadmapStep(root, state)
  if (unclosed) return unclosed

  const found = confirmPr({ root, number, proof, prLookup, stateProblem: pr => pr.merged ? null : `PR ${proof} не слит.` })
  if ('result' in found) return found

  // Пока шёл запрос, документы могли измениться: состояние перечитывается перед записью.
  const fresh = loadTask({ root, id })
  if (!('state' in fresh)) return fresh.response
  const unsynced = syncBlock(fresh.state)
  if (unsynced) return unsynced
  const stage = fresh.state.stages.find(candidate => candidate.name === 'pr')
  if (stage?.status !== 'skipped' || stage.reason !== target.reason) return blocked('Состояние задачи изменилось во время проверки PR. Выполните flow status и повторите команду.')
  const reopened = openRoadmapStep(root, fresh.state)
  if (reopened) return reopened

  stage.status = 'done'
  stage.evidence = proof
  writeState(root, fresh.state)
  removeTaskDocuments(root, id)

  return ok(fresh.state)
}
