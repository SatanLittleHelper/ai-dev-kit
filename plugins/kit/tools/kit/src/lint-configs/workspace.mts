import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

export type Stack = 'angular' | 'nestjs'
export type Project = { dir: string; rel: string; stacks: Stack[]; ambiguous: boolean }
export type Workspace = { root: string; rootStacks: Stack[]; deps: Set<string>; children: Project[]; unsupported: string[] }

type Pkg = Record<string, unknown>

const STACK_PACKAGES: Record<Stack, string> = { angular: '@angular/core', nestjs: '@nestjs/core' }
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git', '.claude', 'tmp'])
const NX_GLOBS = ['apps/*', 'libs/*', 'packages/*']

export function readPackage(dir: string): Pkg | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Pkg
  } catch {
    return undefined
  }
}

function depNames(pkg: Pkg | undefined): string[] {
  if (!pkg) return []
  return ['dependencies', 'devDependencies', 'peerDependencies']
    .flatMap(key => Object.keys((pkg[key] as Record<string, string> | undefined) ?? {}))
}

const stacksOf = (names: string[]): Stack[] =>
  (Object.keys(STACK_PACKAGES) as Stack[]).filter(stack => names.includes(STACK_PACKAGES[stack]))

function workspaceGlobs(root: string, pkg: Pkg | undefined): string[] {
  const field = pkg?.workspaces as string[] | { packages?: string[] } | undefined
  const fromPackage = Array.isArray(field) ? field : field?.packages ?? []
  let fromPnpm: string[] = []
  try {
    const text = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')
    const inline = text.match(/^packages:[ \t]*\[([^\]]*)\]/m)?.[1]
    if (inline !== undefined) {
      fromPnpm = inline.split(',').map(item => item.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
    } else {
      const block = text.split(/^packages:[ \t]*$/m)[1]?.split(/^\S/m)[0] ?? ''
      fromPnpm = [...block.matchAll(/^\s*-\s*['"]?([^'"\s#]+)['"]?/gm)].map(match => match[1])
    }
  } catch { /* файла нет */ }
  const fromNx = existsSync(join(root, 'nx.json')) ? NX_GLOBS : []
  return [...new Set([...fromPackage, ...fromPnpm, ...fromNx])].filter(glob => !glob.startsWith('!'))
}

// Поддержаны `dir`, `dir/*` и `dir/**`; для остальных шаблонов возвращает undefined (о них сообщает отчёт).
function expand(root: string, glob: string): string[] | undefined {
  const base = glob.replace(/\/\*{1,2}$/, '')
  if (base.includes('*')) return undefined
  const full = join(root, base)
  if (glob === base) return [full]
  try {
    return readdirSync(full, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !SKIPPED_DIRS.has(entry.name))
      .map(entry => join(full, entry.name))
  } catch {
    return []
  }
}

export function scan(root: string): Workspace {
  const rootPkg = readPackage(root)
  const rootNames = depNames(rootPkg)
  const rootStacks = stacksOf(rootNames)
  const unsupported: string[] = []
  const expanded = workspaceGlobs(root, rootPkg).flatMap(glob => {
    const dirs = expand(root, glob)
    if (!dirs) unsupported.push(glob)
    return dirs ?? []
  })
  const dirs = [...new Set(expanded)]
    .filter(dir => existsSync(join(dir, 'package.json')) || existsSync(join(dir, 'project.json')))
    .sort()
  const deps = new Set(rootNames)
  const children = dirs.map((dir): Project => {
    const pkg = readPackage(dir)
    const own = depNames(pkg)
    own.forEach(name => deps.add(name))
    const rel = relative(root, dir)
    if (pkg) return { dir, rel, stacks: stacksOf(own), ambiguous: false }
    // без своего package.json (интегрированный Nx) стек берётся из корня; два стека — неоднозначность
    return rootStacks.length > 1
      ? { dir, rel, stacks: [], ambiguous: true }
      : { dir, rel, stacks: rootStacks, ambiguous: false }
  })
  return { root, rootStacks, deps, children, unsupported }
}
