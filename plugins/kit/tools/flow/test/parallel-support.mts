import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeStage, startTask } from '../src/flow.mts'
import type { StageName } from '../src/stages.mts'
import type { TaskState } from '../src/types.mts'
import { readStateFile, tempRoot, writeDoc } from './support.mts'

export const startParallel = (id = 'A1'): { root: string; id: string } => {
  const root = tempRoot()
  const response = startTask({ root, id, noTracker: true })
  if (response.result !== 'ok') throw new Error(JSON.stringify(response))
  return { root, id }
}

export const closeDoc = (root: string, id: string, stage: StageName, text = `документ ${stage}`): void => {
  const response = closeStage({ root, id, stage, evidence: writeDoc(root, stage, text) })
  if (response.result !== 'ok') throw new Error(JSON.stringify(response))
}

export const closeAgent = (root: string, id: string, stage: StageName): void => {
  mkdirSync(join(root, 'tmp', 'flow', id), { recursive: true })
  writeFileSync(join(root, 'tmp', 'flow', id, `${stage}.md`), `итог ${stage}`)
  const response = closeStage({ root, id, stage, evidence: `tmp/flow/${id}/${stage}.md` })
  if (response.result !== 'ok') throw new Error(JSON.stringify(response))
}

export const stateOf = (root: string, id: string): TaskState => readStateFile(root, id)

// Спека и план закрыты: ветки реализации и тест-плана активны.
export const reachBranches = (): { root: string; id: string } => {
  const task = startParallel()
  closeDoc(task.root, task.id, 'spec')
  closeDoc(task.root, task.id, 'plan')
  return task
}
