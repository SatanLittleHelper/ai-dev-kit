import { readdirSync } from 'node:fs'
import { join } from 'node:path'

export interface RoadmapRef { slug: string; dir: string; roadmapFile: string; stateFile: string }

export function readDirectory(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

export function roadmapDirs(root: string): string[] {
  return readDirectory(join(root, 'docs')).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
}

export const findRoadmap = (dir: string): string | undefined =>
  readDirectory(dir).filter(entry => entry.isFile() && entry.name.endsWith('-roadmap.md')).map(entry => entry.name).sort()[0]

export function listRoadmaps(root: string, slug?: string): RoadmapRef[] {
  return roadmapDirs(root).filter(name => slug === undefined || name === slug).flatMap(name => {
    const dir = join(root, 'docs', name)
    const file = findRoadmap(dir)
    return file ? [{ slug: name, dir, roadmapFile: join(dir, file), stateFile: join(dir, 'roadmap-state.json') }] : []
  })
}
