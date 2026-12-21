import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TaskState } from '../types.mts'
import { parallelOf } from './branches.mts'
import type { RunEntry, RunKind } from './types.mts'
import { currentVersions } from './versions.mts'

export type Exec = (command: string, cwd: string) => { code: number }

// Служебные файлы flow и сайдкара меняются при каждой команде и в идентификатор дерева не входят.
const SERVICE = ['tmp/flow/', 'tmp/drafts/', '.doc-review/', '.sidecar-implement/', '.sidecar/']

// Идентификатор объединённого состояния: HEAD, полный дифф рабочей копии с индексом (staged и unstaged, включая удаления) и новые файлы с хешами.
export function mergedStateId(root: string, git: (args: string[]) => string): string {
  const hash = createHash('sha256').update(git(['rev-parse', 'HEAD'])).update(git(['diff', 'HEAD', '--binary']))
  for (const file of git(['ls-files', '-o', '--exclude-standard']).split('\n').filter(file => file && !SERVICE.some(prefix => file.startsWith(prefix))).sort()) {
    hash.update(`${file}\0`)
    if (existsSync(join(root, file))) hash.update(readFileSync(join(root, file)))
  }
  return hash.digest('hex').slice(0, 16)
}

export function beginRun(state: TaskState, id: string, mergedState: string): void {
  parallelOf(state).run = { id, versions: currentVersions(state), state: mergedState, entries: [], finished: false, valid: true }
}

// Команда запускается самим координатором: результат — код выхода, а не переданная строка.
export function executeEntry(state: TaskState, input: { kind: RunKind; command: string; skip?: string; unavailable?: string }, exec: Exec, cwd: string): RunEntry {
  const entry: RunEntry = input.unavailable !== undefined ? { kind: input.kind, command: input.command, outcome: 'unavailable', reason: input.unavailable }
    : input.skip !== undefined ? { kind: input.kind, command: input.command, outcome: 'skipped', reason: input.skip }
      : { kind: input.kind, command: input.command, outcome: exec(input.command, cwd).code === 0 ? 'passed' : 'failed' }
  const parallel = parallelOf(state)
  parallel.run!.entries.push(entry)
  // Повторный запуск вида после исправления снимает требование повтора.
  if (parallel.rerun) parallel.rerun = parallel.rerun.filter(kind => kind !== input.kind)
  return entry
}

export function finishRun(state: TaskState): void {
  parallelOf(state).run!.finished = true
}

// current — идентификатор объединённого состояния на момент проверки: прогон действителен только для него.
export function runVerdict(state: TaskState, required: RunKind[] | null, current?: string): { success: boolean; problems: string[] } {
  const run = state.parallel?.run
  if (!run) return { success: false, problems: ['Общий прогон не выполнялся.'] }
  const problems: string[] = []
  if (!run.valid) problems.push('Прогон устарел: ветка или основание изменились после запуска.')
  if (!run.finished) problems.push('Прогон не завершён.')
  if (!run.state) problems.push('Прогон не зафиксирован на идентифицированном объединённом состоянии.')
  else if (current !== undefined && run.state !== current) problems.push('Объединённое состояние изменилось после прогона: прогон нужно повторить.')
  for (const entry of run.entries) if (entry.outcome !== 'passed') problems.push(`${entry.kind}: ${entry.outcome}${entry.reason ? ` (${entry.reason})` : ''}`)
  const done = new Set(run.entries.map(entry => entry.kind))
  if (required === null) problems.push('Нет согласованного тест-плана: требуемые виды проверок неизвестны.')
  else if (required.length === 0) problems.push('В согласованном тест-плане нет распознанных видов проверок: теги карточек должны быть unit, integration, e2e или «e2e, скриншот».')
  for (const kind of required ?? []) if (!done.has(kind)) problems.push(`Нет результата для ${kind}.`)
  if (state.parallel?.rerun?.length) problems.push(`Не повторены проверки после исправления: ${state.parallel.rerun.join(', ')}.`)
  return { success: problems.length === 0, problems }
}
