import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeStage, skipStage, startTask } from '../src/flow.mts'
import { nextPackage } from '../src/next.mts'
import type { CapabilityTable } from '../src/agent-capabilities.mts'
import type { StageName } from '../src/stages.mts'
import type { FlowResponse } from '../src/types.mts'
import { seedRules } from './rules-support.mts'
import { begin, closeThrough, expectOk, tempRoot, writeDoc } from './support.mts'

export const NOW = new Date(2026, 11, 17)

const DIAGNOSIS = ['# Диагноз', '', '## Симптом', 'с', '', '## Причина', 'п', '', '## Воспроизведение', 'в', '', '## Не проверено', 'н', '', '## Регрессионный тест', 'т', '', '## Решение', 'fix', ''].join('\n')

// Свежая задача на обычном маршруте: правила кита разложены, закрыты ticket и in-progress.
export function freshTask(id = 'E1'): string {
  const root = tempRoot()
  seedRules(root)
  begin(root, id)
  return root
}

// Задача на обычном маршруте, у которой закрыты все стадии до `through` включительно.
export function normalTask(through: StageName, id = 'E1'): string {
  const root = freshTask(id)
  closeThrough(root, id, through)
  return root
}

// Баг: диагноз закрыт, при through = 'plan' закрыт и план.
export function bugTask(through: 'diagnosis' | 'plan', id = 'B-1'): string {
  const root = tempRoot()
  seedRules(root)
  expectOk(startTask({ root, id, noTracker: true, type: 'bug' }))
  expectOk(closeStage({ root, id, stage: 'diagnosis', evidence: writeDoc(root, 'diagnosis', DIAGNOSIS) }))
  if (through === 'plan') expectOk(closeStage({ root, id, stage: 'plan', evidence: writeDoc(root, 'plan') }))
  return root
}

export function skipAs(root: string, stage: StageName, reason: string, id = 'E1'): void {
  expectOk(skipStage({ root, id, stage, reason }))
}

export function writeConfig(root: string, config: unknown, file = 'dev-conventions.json'): void {
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, '.claude', file), JSON.stringify(config))
}

export const asAgent = (root: string, agent: string, method?: string): FlowResponse => nextPackage({ root, now: NOW, agent, ...(method ? { method } : {}) })

export const FIXTURE: CapabilityTable = {
  resumable: { supported: true, launchTool: 'Launch', continueTool: 'Resume', sidecarImplement: true, nesting: 'текстовый запрет' },
  oneshot: { supported: true, launchTool: 'Spawn', continueTool: null, sidecarImplement: true, nesting: 'текстовый запрет' },
  partial: { supported: true, launchTool: 'Fork', continueTool: 'Resume', sidecarImplement: false, nesting: 'текстовый запрет' },
  refused: { supported: false, reason: 'условие 2: вложенный запуск не запрещён технически.' },
}

interface WithOptions { method?: string; capabilities?: CapabilityTable; noSubagents?: boolean }
export const asWith = (root: string, agent: string, options: WithOptions = {}): FlowResponse => nextPackage({ root, now: NOW, agent, ...options })

export const bodyOf = (response: FlowResponse): Record<string, unknown> | undefined => {
  if (response.result !== 'ok') return undefined
  if ('package' in response) return response.package as unknown as Record<string, unknown>
  if ('agentPackage' in response) return response.agentPackage as unknown as Record<string, unknown>
  return undefined
}

export const hasDelegation = (response: FlowResponse): boolean => {
  const body = bodyOf(response)
  return body !== undefined && ('subagentTask' in body || 'mainAgentInstructions' in body)
}

export const taskText = (response: FlowResponse): string => String(bodyOf(response)?.subagentTask ?? '')

export const mainText = (response: FlowResponse): string => ((bodyOf(response)?.mainAgentInstructions as string[] | undefined) ?? []).join('\n')

export const unavailableOf = (response: FlowResponse): string | undefined => bodyOf(response)?.subagentsUnavailable as string | undefined
