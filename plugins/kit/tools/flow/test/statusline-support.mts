import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mock } from 'node:test'
import { run } from '../cli/run.mts'
import { stageNamesFor } from '../src/stages.mts'
import type { TaskType } from '../src/stages.mts'
import { tempRoot } from './support.mts'

export function gitRepo(): string {
  const root = tempRoot()
  execFileSync('git', ['init', '-q'], { cwd: root })
  return root
}

// Состояние задачи: первые done стадий закрыты, следующие skipped пропущены, остальные ждут.
export function put(root: string, id: string, { type, done = 0, skipped = 0 }: { type?: TaskType; done?: number; skipped?: number } = {}): void {
  const stages = stageNamesFor(type).map((name, index) => ({ name, status: index < done ? 'done' : index < done + skipped ? 'skipped' : 'pending' }))
  mkdirSync(join(root, 'tmp', 'flow'), { recursive: true })
  writeFileSync(join(root, 'tmp', 'flow', `${id}.json`), JSON.stringify({ id, ...(type ? { type } : {}), stages }))
}

export interface Result { out: string; err: string; code: number }

// Вызов `flow statusline` в процессе: stdout приходит через write, stderr перехватывается.
export function statusline(cwd: string, ...args: string[]): Result {
  let out = ''
  let err = ''
  const spy = mock.method(process.stderr, 'write', (chunk: unknown) => { err += String(chunk); return true })
  try {
    const code = run(['statusline', ...args], { cwd, out: () => { throw new Error('statusline не пишет через out') }, write: text => { out += text } })
    return { out, err, code }
  } finally {
    spy.mock.restore()
  }
}
