import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

export type Environment = { kind: 'nx' | 'apps' | 'empty'; evidence: string[] }

const SKIPPED = new Set(['node_modules', 'dist', '.git'])

function walk(dir: string, depth: number): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (!entry.isDirectory()) return [path]
    return depth > 0 && !SKIPPED.has(entry.name) ? walk(path, depth - 1) : []
  })
}

export function detect(root: string): Environment {
  if (existsSync(join(root, 'nx.json'))) return { kind: 'nx', evidence: ['nx.json'] }
  const manifests = walk(root, 2)
    .filter(path => path.endsWith('/package.json'))
    .map(path => relative(root, path))
  return { kind: manifests.length ? 'apps' : 'empty', evidence: manifests }
}

export function findSharedGuards(root: string): string | undefined {
  const libs = join(root, 'libs')
  if (!existsSync(libs)) return undefined
  const found = walk(libs, 8).find(
    path =>
      path.endsWith('.ts') &&
      !path.endsWith('.spec.ts') &&
      /export\s+(async\s+)?(function|const)\s+registerProcessGuards\b/.test(readFileSync(path, 'utf8')),
  )
  return found && relative(root, found)
}
