import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { section } from './decision.mts'
import { mark } from './history.mts'
import { JIRA_CLI, runJira, verifiedIssueUrl } from './jira-transition.mts'
import type { JiraOutput, JiraTransition } from './jira-transition.mts'
import { blocked, currentStage, ok } from './responses.mts'
import { stateDir, writeState } from './store.mts'
import { loadTask, withTaskLock } from './task-access.mts'
import { checkJiraInstance } from './ticket.mts'
import type { FlowResponse, TaskState } from './types.mts'

export type JiraComment = (root: string, key: string, file: string, noDryRun: boolean, instance?: string) => JiraOutput

const UNKNOWN_OUTCOME = 5

export const runJiraComment: JiraComment = (root, key, file, noDryRun, instance) =>
  runJira(root, [JIRA_CLI, 'comment', key, '--body-file', file, ...(noDryRun ? ['--no-dry-run'] : [])], instance)

const WAIT_ANSWER = 'Вопрос автору опубликован, статус тикета не менялся. Когда автор ответит, выполните flow restart diagnosis --reason "<что узнали>".'

interface HandoffOptions {
  root: string
  id: string
  comment: JiraComment
  transition: JiraTransition
  noDryRun: boolean
  commentState?: 'posted' | 'missing'
}

export function advanceHandoff(options: HandoffOptions): FlowResponse {
  return withTaskLock(options.root, options.id, () => handoff(options))
}

function handoff({ root, id, comment, transition, noDryRun, commentState }: HandoffOptions): FlowResponse {
  const loaded = loadTask({ root, id })
  if (!('state' in loaded)) return loaded.response
  const { state } = loaded
  if (currentStage(state) !== 'handoff') return blocked('Стадия handoff уже не текущая. Повторите flow status.')

  if (state.tracker !== 'jira') {
    if (state.decision === 'need-info') return blocked('У задачи нет Jira: задайте вопрос пользователю и после ответа выполните flow restart diagnosis --reason "<что узнали>".')
    return close(root, state, 'без трекера')
  }
  if (state.jiraInstance) {
    const problem = checkJiraInstance(root, state.jiraInstance)
    if (problem) return problem
  }

  if (commentState && state.handoff?.comment !== 'sending') return blocked('Флаги --comment-posted и --comment-missing нужны только после публикации с неизвестным исходом.')
  if (commentState === 'posted') state.handoff = { comment: 'posted' }
  if (commentState === 'missing') delete state.handoff
  if (state.handoff?.comment === 'sending') {
    return blocked(`Исход публикации комментария неизвестен. Проверьте карточку ${state.id} и выполните flow next --comment-posted, если комментарий есть, или flow next --comment-missing, если его нет.`)
  }

  if (!state.handoff) {
    const problem = publish(root, state, comment, noDryRun)
    if (problem) return problem
  }
  writeState(root, state)
  if (state.decision === 'need-info') return { ...ok(state), instruction: WAIT_ANSWER }

  const url = verifiedIssueUrl(transition(root, state.id, noDryRun, state.jiraInstance, 'testing'), state.id, state.jiraInstance, 'testing')
  return typeof url === 'string' ? close(root, state, url) : url
}

function publish(root: string, state: TaskState, comment: JiraComment, noDryRun: boolean): FlowResponse | undefined {
  const diagnosis = state.stages.find(stage => stage.name === 'diagnosis')?.evidence
  const body = diagnosis ? section(readFileSync(join(root, diagnosis), 'utf8'), 'Комментарий в Jira') : undefined
  if (!body) return blocked('В согласованном диагнозе нет раздела «## Комментарий в Jira». Выполните flow restart diagnosis.')

  const file = join(stateDir(root), state.id, 'comment.md')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${body}\n`)

  // Отметка ставится до отправки: прерванный процесс не должен приводить к повторной публикации.
  state.handoff = { comment: 'sending' }
  writeState(root, state)
  const reply = comment(root, state.id, file, noDryRun, state.jiraInstance)
  if (reply.code === 0 && /"result":\s*"commented"/.test(reply.stdout)) {
    state.handoff = { comment: 'posted' }
    return undefined
  }
  if (reply.code === UNKNOWN_OUTCOME || reply.code === null) {
    return blocked(`${reply.stderr.trim() || 'Jira CLI не ответил.'} Проверьте карточку ${state.id}, затем flow next --comment-posted или --comment-missing.`)
  }

  delete state.handoff
  writeState(root, state)
  if (reply.code === 0) return blocked(`Комментарий проверен в пробном режиме. Для публикации выполните flow next --task ${state.id} --no-dry-run.`)
  return blocked(reply.stderr.trim() || `Не удалось опубликовать комментарий в ${state.id}.`)
}

function close(root: string, state: TaskState, evidence: string): FlowResponse {
  const stage = state.stages.find(candidate => candidate.name === 'handoff')!
  stage.status = 'done'
  stage.evidence = evidence
  mark(state, 'done', 'handoff')
  writeState(root, state)

  return ok(state)
}
