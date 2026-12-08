import { loadDevConventions, section } from '../../sidecar/src/config.mts'
import type { DocumentStageName } from './stages.mts'

// Ключи политики документов: стадия Flow → имя ключа в dev-conventions. Совмещённый план читает ключ plan (отдельного тест-плана нет).
const keys = { spec: 'spec', 'test-plan': 'testPlan', plan: 'plan' } as const
export type ReviewedStage = keyof typeof keys
export const isReviewedStage = (stage: DocumentStageName): stage is ReviewedStage => stage !== 'diagnosis'

function enabled(value: unknown, key: string): boolean {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, key) &&
    (value as Record<string, unknown>)[key] === true
}

export function documentPolicy(root: string, stage: ReviewedStage): { skipPlannotator: boolean; skipDocReview: boolean } {
  const documents = section(loadDevConventions(root), 'documents')
  const key = keys[stage]
  return {
    skipPlannotator: enabled(documents.skipPlannotator, key),
    skipDocReview: enabled(documents.skipDocReview, key),
  }
}
