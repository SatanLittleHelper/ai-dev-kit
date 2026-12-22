import { lstatSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { removeEmpty } from './archive.mts'
import { FLOW_CLI } from './flow-cli.mts'
import { defaultBranch, fetchOrigin, requireGit, revision } from './git.mts'
import { gitRef } from './source.mts'
import { parseStateText } from './state.mts'
import { blocked, errorMessage, ok } from './types.mts'
import type { CommandResponse, Runner, StateStep } from './types.mts'

const PREVIEW_NOTE = 'Предпросмотр по локальному снимку; реальный запуск обновит origin и перепроверит основу.'

interface SummaryRow {
  id: string
  estimate: StateStep['estimate']
  actualDays: number | null
}

interface FinishOptions {
  run: Runner
  dryRun?: boolean
  env?: NodeJS.ProcessEnv
  hooks?: { failAfter?: 'forget' | 'first-delete' }
  onSummary?(rows: SummaryRow[]): void
}

interface FinishResult {
  commit: string
  removed: string[]
  summary: SummaryRow[]
  note?: string
}

type Git = (...args: string[]) => ReturnType<Runner>

const paths = (text: string): string[] => text.split('\0').filter(Boolean)
export const knownArtifact = (path: string): boolean =>
  /^(?:[^/]+-roadmap\.md|roadmap-state\.json|steps\/[^/]+\/[^/]+-design\.md)$/.test(path)

function differs(git: Git, args: string[], operation: string): boolean {
  const result = git(...args)
  if (result.code === 1) return true
  requireGit(result, operation)
  return false
}

function treeFiles(git: Git, commit: string, dir: string): Map<string, { mode: string; hash: string }> {
  const listed = requireGit(git('ls-tree', '-r', '-z', commit, '--', dir), 'Не удалось прочитать поддерево коммита')
  return new Map(paths(listed).map(entry => {
    const tab = entry.indexOf('\t')
    const [mode, , hash] = entry.slice(0, tab).split(' ')
    return [entry.slice(tab + 1), { mode, hash }]
  }))
}

export const stepDocument = /^steps\/([^/]+)\/[^/]+\.md$/

export function workingFiles(root: string, dir: string) {
  const files: string[] = []
  const dirs: string[] = []
  function walk(path: string): void {
    const entry = lstatSync(join(root, path), { throwIfNoEntry: false })
    if (!entry) return
    if (entry.isDirectory()) {
      for (const name of readdirSync(join(root, path)).sort()) walk(`${path}/${name}`)
      dirs.push(path)
    } else {
      files.push(path)
    }
  }
  walk(dir)
  return { files, dirs }
}

export function forget({ root, run, dir, check }: { root: string; run: Runner; dir: string; check: boolean }): string | undefined {
  const args = [FLOW_CLI, 'forget', '--step-dir', dir, ...(check ? ['--check'] : [])]
  const reply = run(process.execPath, args, { cwd: root })
  const invalid = new Error(`flow forget вернул неожиданный ответ для ${dir}.`)
  const response = (() => {
    try {
      return JSON.parse(reply.stdout) as { result?: unknown; forgotten?: unknown; reason?: unknown } | null
    } catch {
      throw invalid
    }
  })()
  if (reply.code === 0 && response?.result === 'ok' && Array.isArray(response.forgotten)
    && response.forgotten.every(item => typeof item === 'string')) return undefined
  if (reply.code === 1 && response?.result === 'blocked' && typeof response.reason === 'string' && response.reason !== '') {
    return response.reason
  }
  throw invalid
}

function matchesTree({ root, path, git, entry }: {
  root: string
  path: string
  git: Git
  entry: { mode: string; hash: string }
}): boolean {
  const file = lstatSync(join(root, path), { throwIfNoEntry: false })
  if (!file?.isFile() || !['100644', '100755'].includes(entry.mode) || Boolean(file.mode & 0o100) !== (entry.mode === '100755')) {
    return false
  }
  const hash = requireGit(git('hash-object', '--no-filters', '--', path), `Не удалось проверить содержимое ${path}`)
  return hash === entry.hash
}

export function finishRoadmap(root: string, slug: string, options: FinishOptions): CommandResponse<FinishResult> {
  const { run, dryRun, hooks, onSummary } = options
  const git: Git = (...args) => run('git', args, { cwd: root })
  try {
    if (!slug || slug === '.' || slug === '..' || /[\\/\0]/.test(slug)) return blocked('Недопустимый слаг роадмапа.')
    const branch = defaultBranch(run, root)
    if (!dryRun) fetchOrigin(run, root)
    const commit = revision(run, root, `origin/${branch}`)
    const dir = `docs/${slug}`
    const source = gitRef(run, root, commit)
    const read = source.read(`${dir}/roadmap-state.json`)
    if (read.kind === 'error') return blocked(read.message)
    if (read.kind === 'missing' || source.roadmapText(slug) === undefined) {
      return blocked(`Роадмап ${slug} не найден в коммите ${commit}.`)
    }
    const parsed = parseStateText(read.text)
    if (parsed.kind === 'error') return blocked(parsed.message)

    const failures: string[] = []
    const unfinished = parsed.state.steps.filter(step => step.status !== 'closed').map(step => step.id)
    if (unfinished.length) failures.push(`Не закрыты шаги: ${unfinished.join(', ')}.`)
    if (differs(git, ['merge-base', '--is-ancestor', commit, 'HEAD'], 'Не удалось проверить основу')) {
      failures.push(`HEAD не содержит коммит ${commit}.`)
    }
    if (differs(git, ['diff', '--quiet', commit, 'HEAD', '--', dir], 'Не удалось сравнить поддерево')) {
      failures.push(`Поддерево ${dir} в HEAD отличается от ${commit}.`)
    }
    if (differs(git, ['diff', '--cached', '--quiet'], 'Не удалось проверить индекс')) {
      failures.push('Индекс содержит подготовленные изменения.')
    }

    const status = git('--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all', '--no-renames')
    if (status.code !== 0) requireGit(status, 'Не удалось проверить рабочее дерево')
    const working = new Map(paths(status.stdout).map(entry => [entry.slice(3), entry.slice(0, 2)]))
    for (const path of working.keys()) {
      if (!path.startsWith(`${dir}/`)) failures.push(`Рабочее дерево содержит изменения вне роадмапа: ${path}.`)
    }

    const tree = treeFiles(git, commit, dir)
    const docs = lstatSync(join(root, 'docs'), { throwIfNoEntry: false })
    if (docs && !docs.isDirectory()) return blocked('Путь docs должен быть обычным каталогом.')
    const { files, dirs } = workingFiles(root, dir)
    const present = new Set(files)
    const removable: string[] = []
    for (const path of files) {
      const entry = tree.get(path)
      // Локальные планы шагов git не видит: они остаются на месте и удалению роадмапа не мешают.
      if (!entry && stepDocument.test(path.slice(dir.length + 1)) && git('check-ignore', '-q', '--', path).code === 0) continue
      if (!knownArtifact(path.slice(dir.length + 1)) || !entry || !matchesTree({ root, path, git, entry })) {
        failures.push(`Посторонний или изменённый файл: ${path}.`)
      } else {
        removable.push(path)
      }
    }
    const indexed = requireGit(git('ls-files', '-v', '-z', '--', dir), 'Не удалось проверить файлы в индексе')
    const sparse = new Set(paths(indexed).filter(entry => /^s /i.test(entry)).map(entry => entry.slice(2)))
    for (const path of tree.keys()) {
      if (present.has(path)) continue
      if (sparse.has(path)) failures.push(`Файл скрыт sparse-checkout: ${path}.`)
      else if (!knownArtifact(path.slice(dir.length + 1)) || working.get(path) !== ' D') {
        failures.push(`Отсутствует ожидаемый файл: ${path}.`)
      }
    }
    if (failures.length) return blocked(failures.join('\n'), failures.map(message => ({ message })))

    const folders = parsed.state.steps.flatMap(step => step.stepFolder ? [step.stepFolder.replace(/\/+$/, '')] : [])
    for (const folder of folders) {
      const reason = forget({ root, run, dir: folder, check: true })
      if (reason !== undefined) failures.push(`${folder}: ${reason}`)
    }
    if (failures.length) return blocked(failures.join('\n'), failures.map(message => ({ message })))

    const summary = parsed.state.steps.map(step => ({ id: step.id, estimate: step.estimate ?? null, actualDays: step.estimate?.actualDays ?? null }))
    const result = { commit, removed: removable, summary }
    if (dryRun) return ok({ ...result, note: PREVIEW_NOTE })

    onSummary?.(summary)
    for (const folder of folders) {
      const refused = forget({ root, run, dir: folder, check: false })
      if (refused !== undefined) return blocked(`${folder}: ${refused}`)
    }
    if (hooks?.failAfter === 'forget') return blocked('Имитация сбоя после flow forget. Очистку можно повторить.')

    for (const path of removable) {
      const entry = tree.get(path)
      if (!entry || !matchesTree({ root, path, git, entry })) return blocked(`Файл ${path} изменён другим процессом, повторите команду.`)
      rmSync(join(root, path))
      if (hooks?.failAfter === 'first-delete') return blocked('Имитация сбоя после первого удаления. Очистку можно повторить.')
    }
    for (const path of dirs) {
      removeEmpty(join(root, path))
    }
    return ok(result)
  } catch (error) {
    return blocked(errorMessage(error))
  }
}
