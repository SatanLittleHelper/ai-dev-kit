import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { computeScope } from '../../changes/src/scope.mts'
import { loadTesting, ok, readJson, reportPathFor, runId, type Response, type Testing } from './common.mts'

const SKIPPED_DIRS = new Set(['.git', '.claude', 'node_modules', 'dist', 'build', 'coverage', 'tmp', '.nx', '.angular'])

function walk(root: string, dir = '', depth = Infinity): { path: string; dir: boolean }[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(item => {
    if (SKIPPED_DIRS.has(item.name)) return []
    const path = posix.join(dir, item.name)
    if (!item.isDirectory()) return [{ path, dir: false }]
    return [{ path, dir: true }, ...(depth > 1 ? walk(root, path, depth - 1) : [])]
  })
}

function findE2e(root: string, testing: Testing): { path: string; command?: string }[] {
  if (testing.e2e) return testing.e2e.map(({ paths, command }) => ({ path: paths, command }))
  const entries = walk(root, '', 4)
  const suites = entries.filter(({ path, dir }) => {
    const name = posix.basename(path)
    return dir ? name === 'e2e' || name.endsWith('-e2e') : /^(playwright|cypress)\.config\./.test(name)
  })
  const nx = existsSync(join(root, 'nx.json')) ? entries.flatMap(({ path, dir }) => {
    if (dir || !['project.json', 'package.json'].includes(posix.basename(path))) return []
    const project = readJson(join(root, path))
    const config = posix.basename(path) === 'package.json' ? project?.nx : project
    const name = config?.name ?? project?.name
    return config?.targets?.e2e && typeof name === 'string' && /^[\w@/.-]+$/.test(name)
      ? [{ path: posix.dirname(path), command: `npx nx run ${name}:e2e` }]
      : []
  }) : []
  const scripts = Object.keys(readJson(join(root, 'package.json'))?.scripts ?? {}).filter(name => name.startsWith('test:e2e'))
  return [
    ...suites.filter(({ path }) => !nx.some(project => project.path === path)).map(({ path }) => ({ path })),
    ...nx,
    ...scripts.map(name => ({ path: 'package.json', command: `npm run ${name}` })),
  ]
}

function findDocuments(root: string, ticket: string): { documents: string[]; stepFolder?: string } {
  if (!existsSync(join(root, 'docs'))) return { documents: [] }
  const files = walk(root, 'docs').filter(item => !item.dir).map(item => item.path)
  const mentions = new RegExp(`(?<![A-Z0-9])${ticket}(?![0-9])`)
  const found = new Set(files.filter(path => mentions.test(path) || mentions.test(readFileSync(join(root, path), 'utf8'))))
  let stepFolder: string | undefined

  for (const path of files.filter(file => file.endsWith('/roadmap-state.json'))) {
    const step = readJson(join(root, path))?.steps?.find((item: { ticket?: string; id?: string }) => item.ticket === ticket || item.id === ticket)
    if (!step?.stepFolder) continue
    stepFolder = posix.join(step.stepFolder, '/')
    found.add(path)
    for (const file of files.filter(item => item.startsWith(stepFolder!))) found.add(file)
  }

  return { documents: [...found].sort(), stepFolder }
}

function classify(paths: string[], testing: Testing): Record<string, string[]> {
  const surfaces: Record<string, string[]> = {}
  for (const path of paths) {
    const kind = testing.surfaces?.find(surface => posix.matchesGlob(path, surface.paths))?.kind ?? 'unclassified'
    ;(surfaces[kind] ??= []).push(path)
  }
  return surfaces
}

export function inspect(root: string, base?: string): Response {
  const testing = loadTesting(root)
  const scope = computeScope(root, base)
  const branch = spawnSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8' }).stdout.trim()
  const ticket = /[A-Z]+-[0-9]+/.exec(branch)?.[0] ?? null
  const { documents, stepFolder } = ticket ? findDocuments(root, ticket) : { documents: [], stepFolder: undefined }
  const run = runId()
  const date = run.slice(0, 10)
  const planPath = stepFolder
    ? `${stepFolder}${date}-${ticket}-test-plan.md`
    : `tmp/test-plans/${date}-${(branch || 'detached').replaceAll('/', '-')}-test-plan.md`

  return ok({
    scope,
    ticket,
    documents,
    e2e: findE2e(root, testing),
    surfaces: classify(scope.files.map(file => file.path), testing),
    run,
    planPath,
    reportPath: reportPathFor(planPath),
    evidenceDir: `tmp/reports/${run}/`,
  })
}
