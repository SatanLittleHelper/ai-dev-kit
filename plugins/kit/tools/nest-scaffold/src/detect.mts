import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

export type Environment = { kind: 'nx' | 'apps' | 'empty'; evidence: string[] }

const SKIPPED = new Set(['node_modules', 'dist', '.git'])

export function walk(dir: string, depth: number): string[] {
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

function findExport(root: string, dirs: string[], pattern: RegExp): string | undefined {
  for (const dir of dirs.map(name => join(root, name)).filter(existsSync)) {
    const found = walk(dir, 8).find(
      path => path.endsWith('.ts') && !path.endsWith('.spec.ts') && pattern.test(readFileSync(path, 'utf8')),
    )
    if (found) return relative(root, found)
  }
}

export const findSharedGuards = (root: string) =>
  findExport(root, ['libs'], /export\s+(async\s+)?(function|const)\s+registerProcessGuards\b/)
export const findSharedLogger = (root: string) => findExport(root, ['libs', 'apps'], /export\s+class\s+AppLoggerModule\b/)
export const findSharedFilter = (root: string) => findExport(root, ['libs', 'apps'], /implements\s+ExceptionFilter\b/)
