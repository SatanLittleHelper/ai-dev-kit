import type { TaskState } from '../types.mts'
import type { Versions } from './types.mts'

const hashOf = (state: TaskState, name: string): string | undefined => state.stages.find(stage => stage.name === name)?.hash

// Версии согласованных документов: хеши, записанные при закрытии документных стадий.
export const currentVersions = (state: TaskState): Versions => ({ spec: hashOf(state, 'spec') ?? '', plan: hashOf(state, 'plan'), testPlan: hashOf(state, 'test-plan') })

export const sameVersions = (left: Versions, right: Versions): boolean => left.spec === right.spec && left.plan === right.plan && left.testPlan === right.testPlan

// Ветка зависит только от своих документов: реализация — от спеки и плана, тестирование — от спеки и тест-плана.
export const branchVersions = (versions: Versions, branch: 'implement' | 'tests'): Versions =>
  branch === 'implement' ? { spec: versions.spec, plan: versions.plan } : { spec: versions.spec, testPlan: versions.testPlan }
