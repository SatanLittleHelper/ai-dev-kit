import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join, relative } from 'node:path'

export type Stack = 'angular' | 'nestjs'
export type Project = { dir: string; rel: string; stacks: Stack[]; ambiguous: boolean }
export type Workspace = { root: string; rootStacks: Stack[]; deps: Set<string>; children: Project[]; unsupported: string[] }

type Pkg = Record<string, unknown>

const STACK_PACKAGES: Record<Stack, string> = { angular: '@angular/core', nestjs: '@nestjs/core' }
// Nx-интегрированные приложения без своего package.json: стек по executor'ам project.json и стековым файлам.
const STACK_EXECUTORS: Record<Stack, string[]> = {
  angular: ['@angular/', '@angular-devkit/', '@nx/angular'],
  nestjs: ['@nestjs/', '@nx/nest'],
}
const STACK_FILES: Record<Stack, string> = { angular: 'angular.json', nestjs: 'nest-cli.json' }
// Теги Nx как запасной признак стека, если executor'ы его не выдали (например, цели на tsc/tsx).
const STACK_TAGS: Record<Stack, string[]> = { angular: ['platform:web', 'platform:browser'], nestjs: ['platform:node'] }
// E2E-приложения (Playwright, Cypress) стека не имеют: их подключать не к чему.
const E2E_EXECUTORS = ['@nx/playwright', '@nx/cypress']
const E2E_FILES = ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs', 'cypress.config.ts', 'cypress.config.js', 'cypress.config.mjs']
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git', '.claude', 'tmp'])
const NX_GLOBS = ['apps/*', 'libs/*', 'packages/*']

function readJson(path: string): Pkg | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Pkg
  } catch {
    return undefined
  }
}

export function readPackage(dir: string): Pkg | undefined {
  return readJson(join(dir, 'package.json'))
}

// Nx допускает в project.json формат JSONC: комментарии и хвостовые запятые.
// TODO: хвостовая запятая внутри строки будет вырезана неверно, чинить при появлении такого кейса
function readJsonc(path: string): Pkg | undefined {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === '\\') { out += ch + (text[i + 1] ?? ''); i++; continue }
      if (ch === '"') inString = false
      out += ch
      continue
    }
    if (ch === '"') { inString = true; out += ch; continue }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end === -1 ? text.length : end + 1
      continue
    }
    out += ch
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')) as Pkg
  } catch {
    return undefined
  }
}

// Executor цели лежит в `targets` (формат Nx) или `architect` (старый формат Angular CLI).
function projectExecutors(dir: string): string[] {
  const json = readJsonc(join(dir, 'project.json'))
  const targets = (json?.targets ?? json?.architect) as
    | Record<string, { executor?: unknown; builder?: unknown } | undefined>
    | undefined
  if (!targets || typeof targets !== 'object') return []
  return Object.values(targets).flatMap(target =>
    [target?.executor, target?.builder].filter((value): value is string => typeof value === 'string'),
  )
}

function stacksFromProject(dir: string): Stack[] {
  const executors = projectExecutors(dir)
  return (Object.keys(STACK_EXECUTORS) as Stack[]).filter(stack =>
    executors.some(executor => STACK_EXECUTORS[stack].some(prefix => executor.startsWith(prefix)))
    || existsSync(join(dir, STACK_FILES[stack])),
  )
}

function projectTags(dir: string): string[] {
  const tags = readJsonc(join(dir, 'project.json'))?.tags
  return Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string') : []
}

// Теги работают только среди стеков, реально лежащих в корне: иначе они ничего не подключат.
function stacksFromTags(dir: string, rootStacks: Stack[]): Stack[] {
  const tags = projectTags(dir)
  return rootStacks.filter(stack => STACK_TAGS[stack].some(tag => tags.includes(tag)))
}

// Кроме executor'ов и локальных конфигов — имена проекта/таргета и упоминание фреймворка в project.json:
// в Nx конфиг и запускающая команда часто живут в корне, а у проекта остаются только targets с command.
const E2E_SUFFIX = /(?:^|[-_])e2e$/i
const E2E_WORDS = /playwright|cypress/i

function isE2e(dir: string): boolean {
  const json = readJsonc(join(dir, 'project.json'))
  if (json) {
    const name = typeof json.name === 'string' && json.name ? json.name : basename(dir)
    if (E2E_SUFFIX.test(name)) return true
    const targets = (json.targets ?? json.architect) as Record<string, unknown> | undefined
    if (targets && typeof targets === 'object' && Object.keys(targets).some(key => /^e2e\b/i.test(key))) return true
    if (E2E_WORDS.test(JSON.stringify(json))) return true
  }
  return projectExecutors(dir).some(executor => E2E_EXECUTORS.some(prefix => executor.startsWith(prefix)))
    || E2E_FILES.some(file => existsSync(join(dir, file)))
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
    // без своего package.json (интегрированный Nx): сначала стек из project.json;
    // если не распознан — берётся из корня; неопознанные два стека — неоднозначность
    const detected = stacksFromProject(dir)
    if (detected.length === 1) return { dir, rel, stacks: detected, ambiguous: false }
    if (!detected.length) {
      if (isE2e(dir)) return { dir, rel, stacks: [], ambiguous: false }
      const tagged = stacksFromTags(dir, rootStacks)
      if (tagged.length === 1) return { dir, rel, stacks: tagged, ambiguous: false }
    }
    return rootStacks.length > 1 || detected.length > 1
      ? { dir, rel, stacks: [], ambiguous: true }
      : { dir, rel, stacks: rootStacks, ambiguous: false }
  })
  return { root, rootStacks, deps, children, unsupported }
}
