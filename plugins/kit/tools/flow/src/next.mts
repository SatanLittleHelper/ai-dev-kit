import type { CapabilityTable } from './agent-capabilities.mts'
import type { RuleText } from './rules.mts'
import { decideDelegation } from './subagent-delegation.mts'
import { buildDelegation } from './subagent-task.mts'
import { syncBlock } from './drift.mts'
import { activeStages } from './parallel/route.mts'
import { advanceHandoff, runJiraComment } from './handoff.mts'
import type { JiraComment } from './handoff.mts'
import { instructionsFor } from './instructions.mts'
import { advanceJiraStage, runJiraTransition } from './jira-transition.mts'
import type { JiraTransition } from './jira-transition.mts'
import { draftPath, targetPath } from './paths.mts'
import { blocked, currentStage } from './responses.mts'
import { loadRules } from './rules.mts'
import { detectStacks } from './stack.mts'
import { IMPLEMENT_METHODS, isAgentStage } from './stages.mts'
import type { AgentStageName, DocumentStageName } from './stages.mts'
import { closeCommand } from './roadmap-sync.mts'
import { agentPackage, isImplementMethod, methodQuestion } from './stage-work.mts'
import { disagreementInstructions } from './disagreements.mts'
import { documentPolicy, isReviewedStage } from './document-policy.mts'
import { writeState } from './store.mts'
import { resolve } from 'node:path'
import { loadTask, loadTaskLocked, withTaskLock } from './task-access.mts'
import type { FlowResponse, ResetNotice, TaskState, TestPlanMode } from './types.mts'

export function testPlanMode(state: TaskState): TestPlanMode {
  // На маршруте parallel план реализации пишется до тест-плана: сверка ID с тест-планом не применяется.
  if (state.route === 'parallel') return { mode: 'none' }
  const stage = state.stages.find(candidate => candidate.name === 'test-plan')
  if (stage?.status === 'done' && stage.evidence) return { mode: 'separate', path: stage.evidence }
  if (stage?.status === 'skipped' && stage.reason?.startsWith('combined')) return { mode: 'combined' }
  if (stage?.status === 'skipped' && stage.evidence && stage.reason?.startsWith('approved:')) return { mode: 'separate', path: stage.evidence }

  return { mode: 'none' }
}

export function nextPackage({
  root, id, now, jiraTransition = runJiraTransition, jiraComment = runJiraComment, commentState, confirmJira = false, noDryRun = false, method, agent, capabilities, noSubagents, stage: requested,
}: {
  stage?: string
  capabilities?: CapabilityTable
  noSubagents?: boolean
  jiraComment?: JiraComment
  commentState?: 'posted' | 'missing'
  root: string
  method?: string
  agent?: string
  id?: string
  now: Date
  jiraTransition?: JiraTransition
  confirmJira?: boolean
  noDryRun?: boolean
}): FlowResponse {
  const loaded = loadTaskLocked({ root, id })
  if (!('state' in loaded)) return loaded.response

  const { state, reset } = loaded
  const unsynced = syncBlock(state)
  if (unsynced) return unsynced
  if (requested !== undefined && !(activeStages(state) as string[]).includes(requested)) return blocked(`Стадия ${requested} сейчас недоступна. Доступны: ${activeStages(state).join(', ') || 'нет'}.`)
  const stage = (requested as ReturnType<typeof currentStage> | undefined) ?? currentStage(state)
  if (method !== undefined && stage !== 'implement') return blocked('Флаг --method действует только на стадии implement.')
  if (commentState && stage !== 'handoff') return blocked('Флаги --comment-posted и --comment-missing действуют только на стадии handoff.')
  if (stage === 'in-progress') {
    return advanceJiraStage({ root, key: state.id, run: jiraTransition, confirm: confirmJira, noDryRun, priorReset: reset })
  }
  if (stage === 'handoff') {
    return advanceHandoff({ root, id: state.id, comment: jiraComment, transition: jiraTransition, noDryRun, commentState })
  }
  if (confirmJira || noDryRun) return blocked('Флаги --confirm-jira и --no-dry-run действуют только на стадиях in-progress и handoff.')
  if (stage === null) return blocked(`Задача ${state.id} завершена: рабочих пакетов больше нет.`)
if (stage === 'implement' && method !== undefined) {
    if (!isImplementMethod(method)) return blocked(`Неизвестный метод «${method}». Допустимые: ${IMPLEMENT_METHODS.join(', ')}.`)
    return withTaskLock(root, state.id, () => {
      const fresh = loadTask({ root, id: state.id })
      if (!('state' in fresh)) return fresh.response
      if (currentStage(fresh.state) !== 'implement') return blocked('Стадия implement уже не текущая: состояние задачи изменилось. Повторите flow status.')
      fresh.state.method = method
      writeState(root, fresh.state)
      return agentResponse(root, fresh.state, 'implement', agent, fresh.reset, capabilities, noSubagents)
    })
  }
  if (stage === 'implement' && !state.method) {
    // Лёгкий маршрут и согласованный диагноз без плана уже дают согласие на реализацию.
    if (state.type !== 'quick' && (planEvidence(root, state) || !diagnosisPath(root, state))) return methodQuestion()
    return withTaskLock(root, state.id, () => {
      const fresh = loadTask({ root, id: state.id })
      if (!('state' in fresh)) return fresh.response
      if (currentStage(fresh.state) !== 'implement') return blocked('Стадия implement уже не текущая: состояние задачи изменилось. Повторите flow status.')
      fresh.state.method = 'inline'
      writeState(root, fresh.state)
      return agentResponse(root, fresh.state, 'implement', agent, fresh.reset, capabilities, noSubagents)
    })
  }
  if (isAgentStage(stage) || stage === 'review' || stage === 'pr') return agentResponse(root, state, stage, agent, reset, capabilities, noSubagents)

  const stacks = detectStacks(root)
  const loadedRules = loadRules(root, stage, stacks)
  if ('reason' in loadedRules) return blocked(loadedRules.reason)

  const mode = testPlanMode(state)
  const testPlan = stage === 'plan' ? mode : undefined
  const decision = decideDelegation({ root, state, stage, agent, testPlan: mode, capabilities, noSubagents })
  if (decision.kind === 'blocked') return blocked(decision.reason)

  const draft = draftPath(root, state, stage)
  const instructions = [...instructionsFor(stage, stacks, { testPlan, bug: state.type === 'bug', jira: state.tracker === 'jira', agent }), ...(humanConnected(root, stage) ? disagreementInstructions(state) : [])]
  const delegation = decision.kind === 'delegate'
    ? buildDelegation({ agent: decision.agent, capability: decision.capability, id: state.id, stage: decision.stage, resultPath: draft, resultKind: 'draft', sources: decision.sources, rules: loadedRules.rules, instructions })
    : undefined

  return {
    result: 'ok',
    task: state.id,
    stage,
    package: {
      stage,
      draftPath: draft,
      targetPath: targetPath(state, stage, now),
      language: 'ru',
      stacks,
      ...(testPlan ? { testPlan } : {}),
      rulesDir: loadedRules.dir,
      rules: loadedRules.rules,
      instructions,
      ...(delegation ?? {}),
      ...(decision.kind === 'unavailable' ? { subagentsUnavailable: decision.reason } : {}),
    },
    ...(reset ? { reset } : {}),
  }
}

// Человек подключён к документной стадии, если её показ в Plannotator не отключён настройкой.
const humanConnected = (root: string, stage: DocumentStageName): boolean => {
  if (!isReviewedStage(stage)) return true
  try {
    return !documentPolicy(root, stage).skipPlannotator
  } catch {
    return true
  }
}

// Путь плана в состоянии хранится от корня репозитория; агенту отдаётся абсолютный, чтобы он не зависел от текущей папки.
const implementRules = (root: string): RuleText[] => {
  const loaded = loadRules(root, 'plan', [])
  return 'rules' in loaded ? loaded.rules.filter(rule => rule.name === 'base/minimal-change.md') : []
}

const planEvidence = (root: string, state: TaskState): string | undefined => {
  const plan = state.stages.find(candidate => candidate.name === 'plan')
  return plan?.status === 'done' && plan.evidence ? resolve(root, plan.evidence) : undefined
}

const diagnosisPath = (root: string, state: TaskState): string | undefined => {
  const diagnosis = state.stages.find(candidate => candidate.name === 'diagnosis')
  return diagnosis?.evidence ? resolve(root, diagnosis.evidence) : undefined
}

function agentResponse(root: string, state: TaskState, stage: AgentStageName | 'review' | 'pr', agent: string | undefined, reset: ResetNotice | undefined, capabilities?: CapabilityTable, noSubagents?: boolean): FlowResponse {
  const options = { disagreements: stage === 'review' ? disagreementInstructions(state) : undefined, decision: state.decision, diagnosisPath: diagnosisPath(root, state), method: state.method, agent, planPath: planEvidence(root, state), stepDir: state.stepDir, quick: state.type === 'quick', closeCommand: stage === 'pr' ? closeCommand(root, state) : undefined, parallel: state.route === 'parallel' }
  const pack = agentPackage(state.id, stage, options)
  const decision = decideDelegation({ root, state, stage, method: state.method, agent, testPlan: testPlanMode(state), planPath: options.planPath, capabilities, noSubagents })
  if (decision.kind === 'blocked') return blocked(decision.reason)

  const delegation = decision.kind === 'delegate'
    ? buildDelegation({ agent: decision.agent, capability: decision.capability, id: state.id, stage: decision.stage, resultPath: pack.evidencePath!, resultKind: 'evidence', sources: decision.sources, rules: implementRules(root), instructions: pack.instructions, method: state.method })
    : undefined
  const unavailable = decision.kind === 'unavailable' ? { subagentsUnavailable: decision.reason } : {}

  return { result: 'ok', task: state.id, stage, agentPackage: { ...pack, ...(delegation ?? {}), ...unavailable }, ...(reset ? { reset } : {}) }
}
