import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { listExisting, writeConventions, type Manual } from './conventions.mts'
import { detect, findSharedFilter, findSharedGuards, findSharedLogger, type Environment } from './detect.mts'
import { PRISMA_VERSION_SOURCE, selectPackages, type Block } from './dependencies.mts'
import { configureTypescript, dropOxlint, dropReadySignal, isOccupied, moveInto, readJson, useEsm, writeBaseline } from './files.mts'
import type { Runner } from './runner.mts'

export type CreateOptions = {
  name: string
  workspace?: 'nx' | 'nest'
  versioning?: 'yes' | 'no'
  dir?: string
  guards?: string
  logger?: string
  response?: string
  blocks: Block[]
  dryRun: boolean
}

type Question = { flag: string; question: string; options: string[] }
export type Report =
  | { result: 'needs-input'; questions: Question[] }
  | { result: 'blocked'; error: string }
  | {
      result: 'ok' | 'failed'
      environment: Environment['kind']
      appDir: string
      done: string[]
      pending: string[]
      dependencies: { dependencies: string[]; devDependencies: string[] }
      kept?: string[]
      manual?: Manual[]
      error?: string
    }

const STEPS = ['generate', 'typescript', 'dependencies', 'files', 'conventions']
const TMP = '.nest-scaffold-tmp'

function questions(root: string, kind: Environment['kind'], options: CreateOptions): Question[] {
  const found: Question[] = []
  if (kind === 'empty' && !options.workspace) {
    found.push({ flag: '--workspace', question: 'Репозиторий пуст. Создать Nx workspace или отдельное приложение Nest?', options: ['nx', 'nest'] })
  }
  if (kind === 'apps' && !options.dir) {
    found.push({ flag: '--dir', question: 'В репозитории есть приложения без Nx. В какой каталог положить новое?', options: [] })
  }
  if (!options.versioning) {
    found.push({ flag: '--versioning', question: 'Нужно ли URI-версионирование API?', options: ['yes', 'no'] })
  }
  const shared = kind === 'nx' && !options.guards ? findSharedGuards(root) : undefined
  if (shared) {
    found.push({ flag: '--guards', question: `В ${shared} уже есть registerProcessGuards. Импортировать общий (укажите путь импорта) или создать локальный?`, options: ['<путь импорта>', 'local'] })
  }
  const logger = kind === 'nx' && !options.logger ? findSharedLogger(root) : undefined
  if (logger) {
    found.push({ flag: '--logger', question: `В ${logger} уже есть AppLoggerModule. Импортировать общий (укажите путь импорта) или создать локальный?`, options: ['<путь импорта>', 'local'] })
  }
  const filter = kind === 'nx' && !options.response ? findSharedFilter(root) : undefined
  if (filter) {
    found.push({ flag: '--response', question: `В ${filter} уже есть ExceptionFilter. Импортировать общие ApiExceptionFilter и ApiResponseInterceptor (укажите путь импорта), создать локальные или не подключать?`, options: ['<путь импорта>', 'local', 'skip'] })
  }
  return found
}

function declaredPackages(...manifests: string[]): Set<string> {
  return new Set(
    manifests.filter(existsSync).flatMap(path => {
      const manifest = readJson(path)
      return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })
    }),
  )
}

export function create(root: string, options: CreateOptions, runner: Runner): Report {
  const { kind } = detect(root)
  const foreignLock = ['pnpm-lock.yaml', 'yarn.lock'].find(file => existsSync(join(root, file)))
  if (foreignLock) return { result: 'blocked', error: `Поддерживается только npm, найден ${foreignLock}` }
  if (options.workspace && kind !== 'empty') return { result: 'blocked', error: '--workspace допустим только в пустом репозитории' }
  if (options.dir && kind !== 'apps') return { result: 'blocked', error: '--dir допустим только в репозитории с приложениями без Nx' }

  const pending = questions(root, kind, options)
  if (pending.length) return { result: 'needs-input', questions: pending }

  const nx = kind === 'nx' || options.workspace === 'nx'
  const appDir = nx ? `apps/${options.name}` : (options.dir ?? '.')
  const target = resolve(root, appDir)
  const inside = relative(root, target)
  if (inside.startsWith('..') || isAbsolute(inside)) return { result: 'blocked', error: `${appDir} вне репозитория` }
  const occupied = kind === 'empty' ? ['src', 'apps'].find(dir => isOccupied(join(root, dir))) : isOccupied(target) ? appDir : undefined
  if (occupied) return { result: 'blocked', error: `Каталог ${occupied} не пуст` }

  const run = (command: string, args: string[], cwd = root) => {
    const result = runner(command, args, cwd)
    if (result.code !== 0) {
      throw new Error(`${command} ${args.join(' ')}\n${(result.stderr || result.stdout).trim().slice(-4000)}`)
    }
    return result.stdout.trim()
  }
  const nxVersion = () => {
    const manifest = join(root, 'package.json')
    const { dependencies, devDependencies } = existsSync(manifest) ? readJson(manifest) : {}
    const declared: string | undefined = devDependencies?.nx ?? dependencies?.nx
    return declared?.replace(/^[^\d]*/, '') || 'latest'
  }
  const packages = (prisma: string) => {
    // В Nx зависимости общие и живут в корне, отдельному приложению нужны свои.
    const manifests = [join(target, 'package.json'), ...(nx ? [join(root, 'package.json')] : [])]
    return selectPackages(options.blocks, declaredPackages(...manifests), { prisma, nx: nx ? nxVersion() : undefined })
  }

  const done: string[] = []
  let kept: string[] = []
  let manual: Manual[] = []
  let dependencies = packages(`<${PRISMA_VERSION_SOURCE}>`)
  const report = (result: 'ok' | 'failed', error?: string): Report => ({
    result, environment: kind, appDir, done, pending: STEPS.filter(step => !done.includes(step)), dependencies,
    ...(kept.length && { kept }), ...(manual.length && { manual }), ...(error && { error }),
  })
  if (options.dryRun) return report('ok')

  // Генерация идёт во временный каталог: генераторы не должны затирать файлы репозитория.
  const generateAside = (into: string, command: string, args: string[]) => {
    const tmp = join(root, TMP)
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp)
    try {
      run(command, args, tmp)
      return moveInto(join(tmp, options.name), into)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }

  const existing = listExisting(nx ? root : target)
  const logger = options.logger ?? 'local'
  const response = options.response ?? 'local'

  try {
    if (!nx) {
      kept = generateAside(target, 'npx', [
        '--yes', '@nestjs/cli@latest', 'new', options.name, '--package-manager', 'npm', '--type', 'esm',
        '--skip-git', '--skip-install', '--skip-tests', '--no-observe', '--skip-skills', '--no-interactive',
      ])
      if (!existing.has('.oxlintrc.json')) dropOxlint(target)
    } else {
      if (kind === 'empty') {
        kept = generateAside(root, 'npx', [
          '--yes', 'create-nx-workspace@latest', options.name, '--preset=apps', '--packageManager=npm',
          '--nxCloud=skip', '--interactive=false', '--skipGit=true',
        ])
      }
      if (!declaredPackages(join(root, 'package.json')).has('@nx/nest')) {
        run('npm', ['install', '-D', `@nx/nest@${nxVersion()}`])
      }
      run('npx', [
        'nx', 'g', '@nx/nest:application', appDir, '--unitTestRunner=none', '--e2eTestRunner=none',
        '--linter=none', '--no-interactive',
      ])
      dropReadySignal(target)
      useEsm(root, target)
    }
    done.push('generate')

    configureTypescript(target, nx)
    done.push('typescript')

    const installDir = nx ? root : target
    dependencies = packages(run('npm', ['view', `${PRISMA_VERSION_SOURCE}@latest`, 'version'], root))
    // Первый вызов ставит и то, что генератор только объявил.
    run('npm', ['install', ...dependencies.dependencies], installDir)
    if (dependencies.devDependencies.length) run('npm', ['install', '-D', ...dependencies.devDependencies], installDir)
    done.push('dependencies')

    writeBaseline(target, {
      name: options.name, nx, versioning: options.versioning === 'yes', guards: options.guards ?? 'local',
      logger, response, http: options.blocks.includes('http'),
    })
    done.push('files')

    const conventions = writeConventions({ root, appDir, name: options.name, kind, nx, logger, response, existing })
    manual = conventions.manual
    if (conventions.hooks) run('npx', ['husky'], nx ? root : target)
    done.push('conventions')
  } catch (error) {
    return report('failed', (error as Error).message)
  }
  return report('ok')
}
