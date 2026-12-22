import fs from 'node:fs'
import { resolve } from 'node:path'
import { isToleratedMissing } from './invalidate.mts'
import type { TaskState } from './types.mts'

export function unavailableDocuments(root: string, state: TaskState): { stage: string; path: string; kind: 'missing' | 'unreadable' }[] {
  const unavailable: { stage: string; path: string; kind: 'missing' | 'unreadable' }[] = []
  for (const stage of state.stages) {
    if (!stage.hash || !stage.evidence) continue
    const path = resolve(root, stage.evidence)
    try {
      if (!fs.statSync(path).isFile()) throw new Error('Путь не является файлом')
      fs.readFileSync(path)
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
      if (missing && isToleratedMissing(root, state, stage.name)) continue
      unavailable.push({ stage: stage.name, path, kind: missing ? 'missing' : 'unreadable' })
    }
  }
  return unavailable
}
