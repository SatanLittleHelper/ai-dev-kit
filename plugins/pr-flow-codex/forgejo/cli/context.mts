import { conflictFilesOf, parseWorkflow, previewOf, withCode } from '../src/plan.mts'
import type { ConflictFile, PlanContext, Workflow } from '../src/plan.mts'
import type { LocalState } from '../src/next.mts'
import { intakeItems, loadPr } from '../src/status.mts'
import type { ForgeProvider } from '../src/types.mts'

const WORKFLOW_DIRS = ['.forgejo/workflows', '.gitea/workflows', '.github/workflows']
const MERGE_CONFLICT_CODE = 1

export interface Shell {
  readFile(path: string): string
  git?(args: string[]): { code: number; stdout: string }
  listDir?(path: string): string[]
}

function gitOut(shell: Shell, args: string[]): string | null {
  if (!shell.git) return null
  const result = shell.git(args)
  return result.code === 0 ? result.stdout.trim() : null
}

export function localState(shell: Shell, headRef: string): LocalState {
  const status = gitOut(shell, ['status', '--short'])
  const unpushed = gitOut(shell, ['log', `origin/${headRef}..HEAD`, '--oneline'])
  return { dirty: status === null ? null : status !== '', unpushed: unpushed === null ? null : unpushed === '' ? 0 : unpushed.split('\n').length }
}

function workflowsOf(shell: Shell): Workflow[] {
  const found: Workflow[] = []
  for (const dir of WORKFLOW_DIRS) {
    let names: string[]
    try {
      names = shell.listDir?.(dir) ?? []
    } catch {
      continue
    }
    for (const name of names.filter(entry => /\.ya?ml$/.test(entry)).sort()) {
      try {
        found.push(parseWorkflow(`${dir}/${name}`, shell.readFile(`${dir}/${name}`)))
      } catch {
        // нечитаемый файл пропускаем: контекст и так вспомогательный
      }
    }
  }
  return found
}

function conflictOf(shell: Shell, baseRef: string): { files: ConflictFile[] } {
  if (!shell.git) return { files: [] }
  shell.git(['fetch', 'origin', baseRef])
  const merged = shell.git(['merge-tree', '--write-tree', '--name-only', 'HEAD', `origin/${baseRef}`])
  if (merged.code !== MERGE_CONFLICT_CODE) return { files: [] }
  const tree = merged.stdout.split('\n')[0].trim()
  const files = conflictFilesOf(merged.stdout).map(path => {
    const shown = shell.git?.(['show', `${tree}:${path}`])
    return { path, preview: shown && shown.code === 0 ? previewOf(shown.stdout) : '' }
  })
  return { files }
}

// Всё, что нужно для оценки замечаний: полные цитаты, код вокруг места, причины падения CI, файлы конфликта и ветка рабочего дерева.
export async function buildContext(provider: ForgeProvider, number: number, shell: Shell): Promise<PlanContext> {
  const data = await loadPr(provider, number)
  const current = gitOut(shell, ['branch', '--show-current'])
  const failing = data.ci.state === 'failure'
  return {
    number,
    title: data.pull.title,
    headRef: data.pull.headRef,
    baseRef: data.pull.baseRef,
    conflicted: data.pull.conflicted,
    branch: { current, matches: current === null ? null : current === data.pull.headRef },
    items: intakeItems(data).map(item => withCode(item, path => shell.readFile(path))),
    ci: { state: data.ci.state, failed: data.ci.failed, workflows: failing ? workflowsOf(shell) : [] },
    conflict: data.pull.conflicted ? conflictOf(shell, data.pull.baseRef) : null,
  }
}
