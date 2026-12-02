import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { SnapshotError } from './git.mts'
import { findRoadmap, roadmapDirs } from './roadmaps.mts'
import { errorMessage } from './types.mts'
import type { Runner } from './types.mts'

type SourceRead = { kind: 'missing' } | { kind: 'ok'; text: string } | { kind: 'error'; message: string }

export interface Source {
  read(rel: string): SourceRead
  listRoadmapDirs(): string[]
  roadmapText(slug: string): string | undefined
}

export function workingTree(root: string): Source {
  return {
    read: rel => {
      try {
        return { kind: 'ok', text: readFileSync(join(root, rel), 'utf8') }
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? { kind: 'missing' }
          : { kind: 'error', message: errorMessage(error) }
      }
    },
    listRoadmapDirs: () => roadmapDirs(root),
    roadmapText: slug => {
      const dir = join(root, 'docs', slug)
      const file = findRoadmap(dir)
      return file ? readFileSync(join(dir, file), 'utf8') : undefined
    },
  }
}

export function gitRef(run: Runner, cwd: string, ref: string): Source {
  const git = (...args: string[]) => run('git', args, { cwd })
  const lsTree = (dir: string, directoriesOnly = false): string[] => {
    const result = git('ls-tree', ...(directoriesOnly ? ['-d'] : []), '--name-only', '-z', ref, dir)
    if (result.code !== 0) {
      throw new SnapshotError(`Не удалось прочитать дерево ${ref}:${dir}: ${result.stderr.trim() || `код ${result.code}`}`)
    }
    return result.stdout.split('\0').filter(Boolean)
  }

  const paths = new Map<string, SourceRead>()
  function read(rel: string): SourceRead {
    const cached = paths.get(rel)
    if (cached) return cached
    const object = `${ref}:${rel}`
    const exists = git('cat-file', '-e', object)
    let result: SourceRead
    if (exists.code === 0) {
      const shown = git('show', object)
      result = shown.code === 0
        ? { kind: 'ok', text: shown.stdout }
        : { kind: 'error', message: shown.stderr.trim() || `Не удалось прочитать ${object} (код ${shown.code}).` }
    } else {
      result = /does not exist|exists on disk, but not in/.test(exists.stderr)
        ? { kind: 'missing' }
        : { kind: 'error', message: exists.stderr.trim() || `Не удалось проверить ${object} (код ${exists.code}).` }
    }
    paths.set(rel, result)
    return result
  }

  let dirs: string[] | undefined
  return {
    read,
    listRoadmapDirs: () => (dirs ??= lsTree('docs/', true).map(path => basename(path)).sort()),
    roadmapText: slug => {
      const path = lsTree(`docs/${slug}/`).sort().find(name => name.endsWith('-roadmap.md'))
      if (!path) return undefined
      const result = read(path)
      if (result.kind === 'ok') return result.text
      throw new SnapshotError(result.kind === 'error' ? result.message : `Файл ${path} исчез из снимка ${ref}.`)
    },
  }
}
