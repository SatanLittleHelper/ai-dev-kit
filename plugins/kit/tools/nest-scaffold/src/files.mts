import {
  existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates')
const SPEC_FILES = ['src/**/*.spec.ts', 'src/**/*.test.ts']

export const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
export const writeJson = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n')

export const isOccupied = (path: string) => existsSync(path) && readdirSync(path).length > 0

// Переносит сгенерированное в целевой каталог. Существующие файлы остаются, .gitignore дополняется.
export function moveInto(from: string, to: string): string[] {
  const kept: string[] = []
  mkdirSync(to, { recursive: true })
  for (const name of readdirSync(from)) {
    // Кэш Nx привязан к временному пути.
    if (name === '.nx') continue
    const source = join(from, name)
    const target = join(to, name)
    if (!existsSync(target)) renameSync(source, target)
    else if (name === '.gitignore') mergeLines(source, target)
    else kept.push(name)
  }
  rmSync(from, { recursive: true, force: true })
  return kept
}

function mergeLines(source: string, target: string): void {
  const current = readFileSync(target, 'utf8')
  const present = new Set(current.split('\n'))
  const added = readFileSync(source, 'utf8').split('\n').filter(line => line && !present.has(line))
  if (added.length) writeFileSync(target, `${current.replace(/\n*$/, '\n')}${added.join('\n')}\n`)
}

export function configureTypescript(appDir: string, nx: boolean): void {
  const compiled = join(appDir, nx ? 'tsconfig.app.json' : 'tsconfig.json')
  const config = readJson(compiled)
  const options = { ...config.compilerOptions, strict: true, ...(nx && { module: 'esnext', moduleResolution: 'bundler' }) }
  delete options.strictPropertyInitialization
  writeJson(compiled, { ...config, compilerOptions: options })

  const build = join(appDir, nx ? 'tsconfig.app.json' : 'tsconfig.build.json')
  const buildConfig = readJson(build)
  writeJson(build, {
    ...buildConfig,
    // Без rootDir конфиги Vitest в корне сдвинули бы сборку в dist/src.
    ...(!nx && { compilerOptions: { ...buildConfig.compilerOptions, rootDir: './src' } }),
    exclude: [...new Set([...(buildConfig.exclude ?? []), ...SPEC_FILES, 'src/test/**', ...(nx ? [] : ['vitest*.config.ts'])])],
  })

  const types = ['vitest/globals', 'node']
  writeJson(join(appDir, 'tsconfig.spec.json'), nx
    ? {
        // tsconfig.json приложения в Nx пуст, а проект composite требует перечислить все файлы.
        extends: './tsconfig.app.json',
        compilerOptions: {
          types,
          rootDir: '.',
          ...(options.tsBuildInfoFile && { tsBuildInfoFile: 'dist/tsconfig.spec.tsbuildinfo' }),
        },
        include: ['src/**/*.ts', 'vitest*.config.ts'],
        exclude: [],
      }
    : { extends: './tsconfig.json', compilerOptions: { types }, include: [...SPEC_FILES, 'vitest*.config.ts'] })
}

// Без main.ts с сигналом готовности зависящие от serve задачи ждали бы вечно.
export function dropReadySignal(appDir: string): void {
  // Цели приложения лежат в package.json или, в интегрированном workspace, в project.json.
  for (const file of ['package.json', 'project.json']) {
    const path = join(appDir, file)
    if (!existsSync(path)) continue
    const manifest = readJson(path)
    const serve = (file === 'package.json' ? manifest.nx : manifest)?.targets?.serve
    if (!serve?.readyWhen) continue
    delete serve.readyWhen
    writeJson(path, manifest)
  }
}

// Генератор Nx создаёт CommonJS и не умеет ESM: тип пакета и сборку задаём сами.
export function useEsm(root: string, appDir: string): void {
  const manifest = join(appDir, 'package.json')
  writeJson(manifest, { ...(existsSync(manifest) ? readJson(manifest) : { private: true }), type: 'module' })

  const config = join(appDir, 'webpack.config.js')
  const output = readFileSync(config, 'utf8').match(/path:\s*join\(__dirname,\s*'([^']+)'\)/)?.[1]
  if (!output) throw new Error(`Не нашёл output.path в ${config}`)
  writeFileSync(config, render('webpack.config.js.tmpl', {
    __OUTPUT_PATH__: output,
    __ROOT_MANIFEST__: relative(appDir, join(root, 'package.json')),
  }))
}

// Блоки «// #if <флаг>» ... «// #endif» остаются только при включённом флаге.
export const render = (template: string, values: Record<string, string> = {}, flags: string[] = []) =>
  Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(key, value),
    readFileSync(join(TEMPLATES, template), 'utf8').replace(
      /^[ \t]*\/\/ #if (\w+)\n([\s\S]*?)^[ \t]*\/\/ #endif\n/gm,
      (_, flag: string, body: string) => (flags.includes(flag) ? body : ''),
    ),
  )

export type FileOptions = {
  name: string
  nx: boolean
  versioning: boolean
  guards: string
  logger: string
  response: string
  http: boolean
}

const LOGGER_FILES = ['app-logger.module', 'pino-config.constants', 'pino-config.helpers', 'pino-config.loader', 'pino-config.types']
const RESPONSE_FILES = ['api.types', 'api-exception-filter', 'api-response.interceptor']

export function writeBaseline(appDir: string, { name, nx, versioning, guards, logger, response, http }: FileOptions): void {
  const moduleDir = nx ? 'src/app' : 'src'
  const common = nx ? '../common' : './common'
  const values: Record<string, string> = {
    __APP_NAME__: name,
    __APP_MODULE__: nx ? './app/app.module.js' : './app.module.js',
    __GUARDS__: guards === 'local' ? './common/process-guards/index.js' : guards,
    __LOGGER__: logger === 'local' ? `${common}/logger/app-logger.module.js` : logger,
    __RESPONSE__: response === 'local' ? `${common}/response` : response,
    __VERSIONING_IMPORT__: versioning ? ', VersioningType' : '',
    __VERSIONING__: versioning
      ? "  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });\n"
      : '',
  }
  const flags = [
    ...(http ? ['http'] : []),
    ...(response === 'skip' ? [] : ['response', response === 'local' ? 'localResponse' : 'sharedResponse']),
  ]
  const write = (template: string, target: string) => {
    mkdirSync(dirname(join(appDir, target)), { recursive: true })
    writeFileSync(join(appDir, target), render(template, values, flags))
  }

  write('main.ts.tmpl', 'src/main.ts')
  for (const file of ['app.module.ts', 'app.controller.ts', 'app.service.ts']) {
    write(`${file}.tmpl`, `${moduleDir}/${file}`)
  }
  if (guards === 'local') {
    write('process-guards.ts.tmpl', 'src/common/process-guards/index.ts')
    write('process-guards.types.ts.tmpl', 'src/common/process-guards/process-guards.types.ts')
  }
  if (logger === 'local') for (const file of LOGGER_FILES) write(`logger/${file}.ts`, `src/common/logger/${file}.ts`)
  if (response === 'local') for (const file of RESPONSE_FILES) write(`response/${file}.ts`, `src/common/response/${file}.ts`)
}

// Свежему приложению Nest генератор даёт oxlint, а конвенции кита построены на ESLint.
export function dropOxlint(appDir: string): void {
  rmSync(join(appDir, '.oxlintrc.json'), { force: true })
  const path = join(appDir, 'package.json')
  const manifest = readJson(path)
  delete manifest.devDependencies?.oxlint
  delete manifest.devDependencies?.['oxlint-tsgolint']
  writeJson(path, manifest)
}
