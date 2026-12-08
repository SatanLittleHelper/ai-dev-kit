import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { detect } from '../src/detect.mts'
import type { Runner } from '../src/runner.mts'

function put(root: string, files: Record<string, unknown>): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content))
  }
  return root
}

const repo = (files: Record<string, unknown> = {}) => put(mkdtempSync(join(tmpdir(), 'nest-scaffold-')), files)
const json = (root: string, path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'))
const text = (root: string, path: string) => readFileSync(join(root, path), 'utf8')

const NX_ROOT = { 'nx.json': {}, 'package.json': { devDependencies: { nx: '24.1.0' } } }

function fakeRunner(fail?: (line: string) => boolean) {
  const calls: string[] = []
  const run: Runner = (command, args, cwd) => {
    const line = [command, ...args].join(' ')
    calls.push(line)
    if (fail?.(line)) return { code: 1, stdout: '', stderr: 'boom' }
    if (line.includes('@nestjs/cli@latest new')) {
      put(join(cwd, args[args.indexOf('new') + 1]!), {
        'package.json': { name: 'api', devDependencies: { prettier: '^3' } },
        'tsconfig.json': { compilerOptions: { strict: true, strictPropertyInitialization: false } },
        'tsconfig.build.json': { extends: './tsconfig.json', exclude: ['node_modules'] },
        '.gitignore': '/dist\n/node_modules\n',
        'README.md': 'generated',
        'src/main.ts': 'generated',
      })
    }
    if (line.includes('create-nx-workspace')) {
      put(join(cwd, args[args.indexOf('create-nx-workspace@latest') + 1]!), NX_ROOT)
    }
    if (line.includes('@nx/nest:application')) {
      put(cwd, {
        'apps/api/package.json': { nx: { targets: { serve: { readyWhen: { signal: true } } } } },
        'apps/api/tsconfig.app.json': { compilerOptions: {}, exclude: [] },
        'apps/api/tsconfig.json': {},
        'apps/api/src/main.ts': 'generated',
        'apps/api/webpack.config.js': "module.exports = { output: { path: join(__dirname, '../../dist/apps/api') } }",
      })
    }
    // Интегрированный workspace: project.json вместо package.json у приложения
    if (line.includes('@nx/nest:application') && existsSync(join(cwd, 'integrated'))) {
      rmSync(join(cwd, 'apps/api/package.json'))
      put(cwd, { 'apps/api/project.json': { targets: { serve: { readyWhen: { signal: true } } } } })
    }
    if (line.startsWith('npm view')) return { code: 0, stdout: '7.10.1\n', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { run, calls }
}

function call(root: string, args: string[], fail?: (line: string) => boolean) {
  const runner = fakeRunner(fail)
  const result = dispatch(args, root, runner.run)
  return { ...result, report: JSON.parse(result.stdout || '{}'), calls: runner.calls }
}

test('U1: окружение определяется по файлам', () => {
  assert.equal(detect(repo(NX_ROOT)).kind, 'nx')
  assert.equal(detect(repo({ 'services/web/package.json': {} })).kind, 'apps')
  assert.equal(detect(repo({ 'README.md': 'x', 'node_modules/a/package.json': {} })).kind, 'empty')
})

test('U2: без решений пользователя — needs-input и ни одной команды', () => {
  const empty = call(repo(), ['create', 'api'])
  assert.equal(empty.code, 2)
  assert.equal(empty.report.result, 'needs-input')
  assert.deepEqual(empty.report.questions.map((q: { flag: string }) => q.flag), ['--workspace', '--versioning'])
  assert.deepEqual(empty.calls, [])

  const apps = call(repo({ 'package.json': {} }), ['create', 'api', '--versioning', 'no'])
  assert.deepEqual(apps.report.questions.map((q: { flag: string }) => q.flag), ['--dir'])

  const shared = repo({ ...NX_ROOT, 'libs/helpers/src/guards.ts': 'export function registerProcessGuards() {}' })
  const guards = call(shared, ['create', 'api', '--versioning', 'no'])
  assert.deepEqual(guards.report.questions.map((q: { flag: string }) => q.flag), ['--guards'])
})

test('U3: непустой каталог, чужой lock-файл и неверные аргументы — отказ без команд', () => {
  const cases: [Record<string, unknown>, string[]][] = [
    [{ ...NX_ROOT, 'apps/api/keep.txt': 'x' }, ['create', 'api', '--versioning', 'no']],
    [{ 'package.json': {}, 'svc/keep.txt': 'x' }, ['create', 'api', '--versioning', 'no', '--dir', 'svc']],
    [{ 'src/keep.ts': 'x' }, ['create', 'api', '--versioning', 'no', '--workspace', 'nest']],
    [{ 'package.json': {} }, ['create', 'api', '--versioning', 'no', '--dir', '../outside']],
    [{ ...NX_ROOT, 'pnpm-lock.yaml': '' }, ['create', 'api', '--versioning', 'no']],
    [NX_ROOT, ['create', 'Bad Name', '--versioning', 'no']],
    [NX_ROOT, ['create', 'api', '--versioning', 'maybe']],
    [NX_ROOT, ['create', 'api', '--versioning', 'no', '--with', 'redis']],
  ]
  for (const [files, args] of cases) {
    const outcome = call(repo(files), args)
    assert.equal(outcome.code, 2, args.join(' '))
    assert.deepEqual(outcome.calls, [])
  }
})

test('U4: состав зависимостей, необязательные блоки и исключения из latest', () => {
  const root = repo({ 'nx.json': {}, 'package.json': { dependencies: { joi: '1' }, devDependencies: { nx: '24.1.0' } } })
  const base = call(root, ['create', 'api', '--versioning', 'no', '--dry-run']).report.dependencies
  assert.ok(base.dependencies.includes('@nestjs/config@latest'))
  assert.ok(base.dependencies.includes('prisma@<@prisma/client>'))
  assert.ok(base.devDependencies.includes('eslint@^9'))
  assert.ok(base.devDependencies.includes('@nestjs/testing@latest'))
  assert.ok(base.devDependencies.includes('@nx/eslint-plugin@24.1.0'))
  assert.ok(!base.dependencies.some((d: string) => d.startsWith('joi@')))
  assert.ok(!base.dependencies.includes('axios@latest'))

  const extra = call(root, ['create', 'api', '--versioning', 'no', '--dry-run', '--with', 'http,auth'])
  assert.ok(extra.report.dependencies.dependencies.includes('axios@latest'))
  assert.ok(extra.report.dependencies.dependencies.includes('jose@latest'))
  assert.deepEqual(extra.calls, [])
})

test('U5: standalone — флаги генератора, strict, базовые файлы', () => {
  const root = repo({ 'README.md': 'мой', '.gitignore': 'tmp/\n' })
  const outcome = call(root, ['create', 'api', '--workspace', 'nest', '--versioning', 'yes'])

  assert.equal(outcome.code, 0, outcome.stdout)
  const generator = outcome.calls.find(c => c.includes('@nestjs/cli@latest new'))!
  for (const flag of ['--type esm', '--skip-tests', '--no-observe', '--skip-install', '--skip-git']) {
    assert.ok(generator.includes(flag), flag)
  }
  assert.ok(outcome.calls.some(c => c.startsWith('npm install ') && c.includes('prisma@7.10.1')))
  assert.deepEqual(json(root, 'tsconfig.json').compilerOptions, { strict: true })
  assert.ok(json(root, 'tsconfig.build.json').exclude.includes('src/**/*.test.ts'))
  assert.deepEqual(json(root, 'tsconfig.spec.json').compilerOptions.types, ['vitest/globals', 'node'])
  assert.match(text(root, 'src/main.ts'), /enableVersioning/)
  assert.match(text(root, 'src/main.ts'), /from '\.\/app\.module\.js'/)
  assert.match(text(root, 'src/main.ts'), /from '\.\/common\/process-guards\/index\.js'/)
  assert.match(text(root, 'src/app.module.ts'), /from '\.\/app\.service\.js'/)
  assert.match(text(root, 'src/app.service.ts'), /service: 'api'/)
  assert.ok(existsSync(join(root, 'src/common/process-guards/index.ts')))
  // U7: существующие файлы не затираются, .gitignore дополняется
  assert.equal(text(root, 'README.md'), 'мой')
  assert.equal(text(root, '.gitignore'), 'tmp/\n/dist\n/node_modules\n')
  assert.ok(!existsSync(join(root, '.nest-scaffold-tmp')))
})

test('U5: Nx — генератор без тестов, пути src/app и общий guard', () => {
  const root = repo(NX_ROOT)
  const outcome = call(root, ['create', 'api', '--versioning', 'no', '--guards', '@org/helpers/nest'])

  assert.equal(outcome.code, 0, outcome.stdout)
  assert.ok(outcome.calls.some(c => c.includes('@nx/nest@24.1.0')))
  const generator = outcome.calls.find(c => c.includes('@nx/nest:application'))!
  for (const flag of ['apps/api', '--unitTestRunner=none', '--e2eTestRunner=none', '--linter=none']) {
    assert.ok(generator.includes(flag), flag)
  }
  assert.equal(json(root, 'apps/api/tsconfig.app.json').compilerOptions.strict, true)
  // В Nx tsconfig.json приложения пуст: опции декораторов есть только в tsconfig.app.json
  assert.equal(json(root, 'apps/api/tsconfig.spec.json').extends, './tsconfig.app.json')
  assert.deepEqual(json(root, 'apps/api/tsconfig.spec.json').exclude, [])
  assert.match(text(root, 'apps/api/src/main.ts'), /from '\.\/app\/app\.module\.js'/)
  // Генератор Nx создаёт CommonJS: ESM включается своими настройками
  assert.equal(json(root, 'apps/api/package.json').type, 'module')
  assert.equal(json(root, 'apps/api/tsconfig.app.json').compilerOptions.module, 'esnext')
  assert.equal(json(root, 'apps/api/tsconfig.app.json').compilerOptions.moduleResolution, 'bundler')
  const webpack = text(root, 'apps/api/webpack.config.js')
  assert.match(webpack, /outputModule: true/)
  assert.match(webpack, /'\.\.\/\.\.\/dist\/apps\/api'/)
  assert.match(webpack, /'\.\.\/\.\.\/package\.json'/)
  assert.match(text(root, 'apps/api/src/main.ts'), /from '@org\/helpers\/nest'/)
  assert.doesNotMatch(text(root, 'apps/api/src/main.ts'), /enableVersioning/)
  assert.ok(existsSync(join(root, 'apps/api/src/app/app.controller.ts')))
  assert.ok(!existsSync(join(root, 'apps/api/src/common/process-guards')))
  assert.equal(json(root, 'apps/api/package.json').nx.targets.serve.readyWhen, undefined)
})

test('U5: пустой репозиторий с выбором Nx создаёт workspace в корне', () => {
  const root = repo()
  const outcome = call(root, ['create', 'api', '--workspace', 'nx', '--versioning', 'no'])

  assert.equal(outcome.code, 0, outcome.stdout)
  assert.ok(existsSync(join(root, 'nx.json')))
  assert.ok(existsSync(join(root, 'apps/api/src/app/app.module.ts')))
})

test('U6: ошибка команды — код 1 и списки шагов', () => {
  const outcome = call(repo(NX_ROOT), ['create', 'api', '--versioning', 'no'], line => line.includes('@nestjs/config'))

  assert.equal(outcome.code, 1)
  assert.equal(outcome.report.result, 'failed')
  assert.deepEqual(outcome.report.done, ['generate', 'typescript'])
  assert.deepEqual(outcome.report.pending, ['dependencies', 'files'])
  assert.match(outcome.report.error, /boom/)
})

test('U4: отдельному приложению пакеты ставятся, даже если они объявлены в корне репозитория', () => {
  const root = repo({ 'package.json': { dependencies: { joi: '1' } } })
  const outcome = call(root, ['create', 'api', '--versioning', 'no', '--dir', 'services/api'])

  assert.equal(outcome.code, 0, outcome.stdout)
  assert.ok(outcome.report.dependencies.dependencies.includes('joi@latest'))
})

test('U5: workspace с project.json и без composite', () => {
  const root = repo({ ...NX_ROOT, integrated: '' })
  const outcome = call(root, ['create', 'api', '--versioning', 'no'])

  assert.equal(outcome.code, 0, outcome.stdout)
  assert.equal(json(root, 'apps/api/project.json').targets.serve.readyWhen, undefined)
  // Без incremental и composite TypeScript отвергает tsBuildInfoFile
  assert.equal(json(root, 'apps/api/tsconfig.spec.json').compilerOptions.tsBuildInfoFile, undefined)
})
