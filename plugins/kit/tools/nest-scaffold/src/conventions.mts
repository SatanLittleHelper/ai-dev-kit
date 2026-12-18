import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { walk } from './detect.mts'
import { readJson, render, writeJson } from './files.mts'
import type { Environment } from './detect.mts'

export type Manual = { file: string; reason: string; snippet: string }

export type ConventionOptions = {
  root: string
  appDir: string
  name: string
  kind: Environment['kind']
  nx: boolean
  logger: string
  response: string
  // Файлы, лежавшие в репозитории до запуска: их нельзя перезаписывать.
  existing: Set<string>
}

export const listExisting = (dir: string) =>
  new Set(existsSync(dir) ? walk(dir, 3).map(path => relative(dir, path)) : [])

const VITEST_CONFIGS = ['vitest.config.ts', 'vitest.integration.config.ts', 'vitest.e2e.config.ts']
const TEST_COMMANDS = {
  test: 'vitest run',
  'test:cov': 'vitest run --coverage',
  'test:integration': 'vitest run --config vitest.integration.config.ts',
  'test:e2e': 'vitest run --config vitest.e2e.config.ts',
}
const LOG_ENV = ['LOG_LEVEL=info', 'LOG_PRETTY=true', 'LOG_PRETTY_SINGLE_LINE=true', 'PINO_CONFIG_ENABLED=false']
// Те же настройки под другим именем: новый файл рядом перебил бы их.
const ALTERNATIVES: Record<string, { files: RegExp; key: string }> = {
  '.prettierrc': { files: /^(\.prettierrc\..+|prettier\.config\..+)$/, key: 'prettier' },
  '.lintstagedrc.js': { files: /^(\.lintstagedrc(\..+)?|lint-staged\.config\..+)$/, key: 'lint-staged' },
  '.lintstagedrc.cjs': { files: /^(\.lintstagedrc(\..+)?|lint-staged\.config\..+)$/, key: 'lint-staged' },
}
const COMPOSE_FILE = /^(devops\/)?(docker-)?compose[^/]*\.ya?ml$/

export function writeConventions(options: ConventionOptions): { manual: Manual[]; hooks: boolean } {
  const { root, appDir, name, kind, nx, logger, response, existing } = options
  const target = join(root, appDir)
  // В Nx общие файлы лежат в корне, отдельное приложение держит всё у себя.
  const home = nx ? root : target
  const hooks = kind !== 'apps'
  const manual: Manual[] = []
  const fromRoot = (path: string) => relative(root, join(home, path))
  const read = (path: string) => (existsSync(join(home, path)) ? readFileSync(join(home, path), 'utf8') : '')
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(home, path)), { recursive: true })
    writeFileSync(join(home, path), content)
  }
  const ask = (file: string, reason: string, snippet: string) => manual.push({ file, reason, snippet })

  const configuredElsewhere = (path: string) => {
    const alternative = ALTERNATIVES[path]
    if (!alternative) return false
    return [...existing].some(file => alternative.files.test(file)) ||
      (existing.has('package.json') && alternative.key in readJson(join(home, 'package.json')))
  }

  const create = (path: string, content: string, mode?: number) => {
    if (!existing.has(path) && configuredElsewhere(path)) {
      ask(fromRoot(path), 'настройка уже задана в другом файле', content)
      return
    }
    if (existing.has(path)) {
      if (read(path) !== content) ask(fromRoot(path), 'файл уже есть и не изменён', content)
      return
    }
    write(path, content)
    if (mode) chmodSync(join(home, path), mode)
  }
  const appendLines = (path: string, lines: string[], key = (line: string) => line) => {
    const current = read(path)
    const present = new Set(current.split('\n').map(key))
    const added = lines.filter(line => !present.has(key(line)))
    if (added.length) write(path, `${current && current.replace(/\n*$/, '\n')}${added.join('\n')}\n`)
  }
  const addScripts = (scripts: Record<string, string>) => {
    const manifest = readJson(join(home, 'package.json'))
    const current: Record<string, string> = { ...manifest.scripts }
    const conflicts: Record<string, string> = {}
    for (const [script, command] of Object.entries(scripts)) {
      if (!existing.has('package.json') || !current[script]) current[script] = command
      else if (current[script] !== command) conflicts[script] = command
    }
    writeJson(join(home, 'package.json'), { ...manifest, scripts: current })
    if (Object.keys(conflicts).length) {
      ask(fromRoot('package.json'), 'скрипты с такими именами уже есть', JSON.stringify(conflicts, null, 2))
    }
  }

  const inApp = (path: string, content: string) => {
    mkdirSync(dirname(join(target, path)), { recursive: true })
    writeFileSync(join(target, path), content)
  }
  for (const config of VITEST_CONFIGS) inApp(config, render(`vitest/${config}`))
  inApp('src/test/vitest.setup.ts', render('vitest/vitest.setup.ts'))

  create('.prettierrc', render('eslint/prettierrc'))
  create('.prettierignore', render('eslint/prettierignore'))

  const kitLint = join(root, '.shared-rules/configs/lint')
  const hasKitLint = ['typescript.mjs', 'nestjs.mjs'].every(file => existsSync(join(kitLint, file)))
  const eslintConfig = (variant: 'nx' | 'standalone') => {
    const config = render('eslint/base.config.mjs', {}, [variant])
    if (!hasKitLint) return config
    const relativeKit = relative(home, kitLint).replaceAll('\\', '/')
    const path = relativeKit.startsWith('./') || relativeKit.startsWith('../') ? relativeKit : `./${relativeKit}`
    const imports = `import { typescript } from '${path}/typescript.mjs';\nimport { nestjs } from '${path}/nestjs.mjs';\n`
    return `${imports}${config.replace('export default [', 'export default [\n  ...typescript(import.meta.dirname),\n  ...nestjs(import.meta.dirname),')}`
  }

  let project = name
  if (nx) {
    create('eslint.base.config.mjs', eslintConfig('nx'))
    inApp('eslint.config.mjs', render('eslint/app.config.mjs'))

    // Цели приложения лежат в project.json или, если его нет, в package.json.
    const file = existsSync(join(target, 'project.json')) ? 'project.json' : 'package.json'
    const manifest = readJson(join(target, file))
    project = manifest.name ?? name
    const holder = file === 'project.json' ? manifest : (manifest.nx ??= {})
    const commands = { lint: 'eslint src', ...TEST_COMMANDS }
    holder.targets = {
      ...holder.targets,
      ...Object.fromEntries(Object.entries(commands).map(([target, command]) =>
        [target, { executor: 'nx:run-commands', options: { command, cwd: '{projectRoot}' } }])),
    }
    writeJson(join(target, file), manifest)
    addScripts({ [`start:${name}`]: `nx run ${project}:serve`, prepare: 'husky' })
  } else {
    create('eslint.config.mjs', eslintConfig('standalone'))
    addScripts({ lint: 'eslint src', ...TEST_COMMANDS, ...(hooks && { prepare: 'husky' }) })
  }

  const hookFiles = [
    ['.husky/pre-commit', 'husky/pre-commit'],
    ['.husky/pre-push', nx ? 'husky/pre-push.nx' : 'husky/pre-push.standalone'],
    [nx ? '.lintstagedrc.cjs' : '.lintstagedrc.js', nx ? 'husky/lintstagedrc.nx.cjs' : 'husky/lintstagedrc.standalone.js'],
  ] as const
  for (const [path, template] of hookFiles) {
    if (hooks) create(path, render(template), path.startsWith('.husky') ? 0o755 : undefined)
    else ask(path, `хуки общие на весь репозиторий; команды выполнять в ${appDir}`, render(template))
  }

  const envPrefix = name.toUpperCase().replaceAll('-', '_')
  appendLines('.env.example', ['PORT=3000', ...LOG_ENV], line => line.split('=')[0]!)
  create('.dockerignore', render('docker/dockerignore'))
  const hasCompose = [...existing].some(path => COMPOSE_FILE.test(path))
  const makefile = render('docker/Makefile', { __ENV_FILE__: nx ? '' : '$(if $(wildcard .env),--env-file .env) ' })
  if (nx) {
    const webpack = join(target, 'webpack.config.js')
    const output = existsSync(webpack) ? readFileSync(webpack, 'utf8').match(/import\.meta\.dirname, '([^']+)'/)?.[1] : undefined
    const dist = output?.startsWith('../../dist') ? 'dist/apps/${APP_NAME}' : 'apps/${APP_NAME}/dist'
    const dockerfile = render('docker/Dockerfile.nx', { __DIST__: dist })
    if (existing.has('devops/Dockerfile')) {
      ask('devops/Dockerfile', 'общий Dockerfile уже есть: проверьте, что он собирает приложение по ARG APP_NAME', dockerfile)
    } else create('devops/Dockerfile', dockerfile)
    appendLines(
      'devops/.env.example',
      [`${envPrefix}_PORT=3000`, `${envPrefix}_LOG_LEVEL=info`, `${envPrefix}_LOG_PRETTY=false`],
      line => line.split('=')[0]!,
    )
  } else {
    create('devops/Dockerfile', render('docker/Dockerfile.standalone'))
  }
  const service = render('docker/service.nx.yml', { __APP_NAME__: name, __ENV_PREFIX__: envPrefix })
  const repository = basename(root).toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^[^a-z0-9]+/, '')
  const compose = nx
    ? `name: ${repository || name}\n\nservices:\n${service}`
    : render('docker/compose.standalone.yml', { __PROJECT_NAME__: name })
  if (hasCompose) {
    ask('devops/docker-compose.yml', 'compose-файл уже есть: добавьте в него сервис', compose)
    if (!existing.has('Makefile')) ask('Makefile', 'не создан: compose-файл репозитория называется иначе', makefile)
    else ask('Makefile', 'файл уже есть и не изменён', makefile)
  } else {
    create('devops/docker-compose.yml', compose)
    create('Makefile', makefile)
  }

  const ignored = [
    ...(nx ? ['.env'] : ['/node_modules', '/dist', '/coverage', '.env']),
    ...render('docs/gitignore.txt').split('\n').filter(Boolean),
  ]
  appendLines('.gitignore', ignored)

  const loggerLocation = logger === 'local' ? `${nx ? `${appDir}/` : ''}src/common/logger/app-logger.module.ts` : logger
  const sections = [render('docs/nestjs.md', { __APP_NAME__: name, __LOGGER_LOCATION__: loggerLocation }), render('docs/workflow.md')]
  const docs = ['CLAUDE.md', 'AGENTS.md'].filter(path => existsSync(join(home, path)))
  for (const path of docs.length ? docs : ['CLAUDE.md']) {
    for (const section of sections) {
      const current = read(path)
      const heading = section.match(/^## .+$/m)![0]
      if (!current.includes(heading)) write(path, `${current && current.replace(/\n*$/, '\n\n')}${section}`)
    }
  }

  if (response === 'skip') {
    ask(
      relative(root, join(target, nx ? 'src/app/app.module.ts' : 'src/app.module.ts')),
      'подключите общие фильтр и интерцептор; интерцептор ответа — последним среди APP_INTERCEPTOR',
      '{ provide: APP_INTERCEPTOR, useClass: <интерцептор> },\n{ provide: APP_FILTER, useClass: <фильтр> },',
    )
  }

  return { manual, hooks }
}
