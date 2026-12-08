import {
  existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates')
const SPEC_FILES = ['src/**/*.spec.ts', 'src/**/*.test.ts']

export const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const writeJson = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n')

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
  writeJson(build, { ...buildConfig, exclude: [...new Set([...(buildConfig.exclude ?? []), ...SPEC_FILES])] })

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
        include: ['src/**/*.ts', 'vitest.config.ts'],
        exclude: [],
      }
    : { extends: './tsconfig.json', compilerOptions: { types }, include: [...SPEC_FILES, 'vitest.config.ts'] })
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

const render = (template: string, values: Record<string, string>) =>
  Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(key, value),
    readFileSync(join(TEMPLATES, template), 'utf8'),
  )

export type FileOptions = { name: string; nx: boolean; versioning: boolean; guards: string }

export function writeBaseline(appDir: string, { name, nx, versioning, guards }: FileOptions): void {
  const moduleDir = nx ? 'src/app' : 'src'
  const local = guards === 'local'
  const values: Record<string, string> = {
    __APP_NAME__: name,
    __APP_MODULE__: nx ? './app/app.module.js' : './app.module.js',
    __GUARDS__: local ? './common/process-guards/index.js' : guards,
    __VERSIONING_IMPORT__: versioning ? ', VersioningType' : '',
    __VERSIONING__: versioning
      ? "  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });\n"
      : '',
  }
  const write = (template: string, target: string) => {
    mkdirSync(dirname(join(appDir, target)), { recursive: true })
    writeFileSync(join(appDir, target), render(template, values))
  }

  write('main.ts.tmpl', 'src/main.ts')
  for (const file of ['app.module.ts', 'app.controller.ts', 'app.service.ts']) {
    write(`${file}.tmpl`, `${moduleDir}/${file}`)
  }
  if (local) write('process-guards.ts.tmpl', 'src/common/process-guards/index.ts')
}
