import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { TaskState } from '../types.mts'
import type { RunKind } from './types.mts'

export const RUN_KINDS: RunKind[] = ['unit', 'screenshot', 'integration', 'e2e']

const CARD_TAGS = /^\*\*[UIE]\d+ · .+\*\*\s+\[([^\]]+)\]/gm

// Виды, которые требует тест-план: по тегам карточек [unit], [integration], [e2e] и [e2e, скриншот] (последняя даёт screenshot, а не e2e).
export function kindsOf(testPlanText: string): RunKind[] {
  const found = new Set<RunKind>()
  for (const match of testPlanText.matchAll(CARD_TAGS)) {
    const tags = match[1].split(',').map(tag => tag.trim())
    if (tags.includes('скриншот')) found.add('screenshot')
    else if (tags[0] === 'unit' || tags[0] === 'integration' || tags[0] === 'e2e') found.add(tags[0])
  }
  return RUN_KINDS.filter(kind => found.has(kind))
}

// Согласованный тест-план задачи: закрыт либо пропущен с записанным согласованным файлом. Нет такого или файл недоступен — null.
export function requiredKinds(root: string, state: TaskState): RunKind[] | null {
  const stage = state.stages.find(candidate => candidate.name === 'test-plan')
  const settled = stage?.status === 'done' || (stage?.status === 'skipped' && Boolean(stage.evidence))
  if (!settled || !stage?.evidence) return null
  // Путь доказательства: относительно корня (CLI) или абсолютный (помощники тестов) — resolve покрывает обе формы.
  const file = resolve(root, stage.evidence)
  if (!existsSync(file)) return null
  return kindsOf(readFileSync(file, 'utf8'))
}
