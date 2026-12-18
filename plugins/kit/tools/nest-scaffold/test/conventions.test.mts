import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { call, json, NX_ROOT, repo, text } from './support.mts'

const STANDALONE = ['create', 'api', '--workspace', 'nest', '--versioning', 'no']
const NX = ['create', 'api', '--versioning', 'no']
const has = (root: string, ...paths: string[]) => paths.forEach(path => assert.ok(existsSync(join(root, path)), path))
const lacks = (root: string, ...paths: string[]) => paths.forEach(path => assert.ok(!existsSync(join(root, path)), path))
const flags = (report: { questions: { flag: string }[] }) => report.questions.map(q => q.flag)

test('каркас подключает общие настройки, когда кит доступен', () => {
  const root = repo({
    ...NX_ROOT,
    '.claude/ai-dev-kit/configs/lint/typescript.mjs': 'export const typescript = () => []',
    '.claude/ai-dev-kit/configs/lint/nestjs.mjs': 'export const nestjs = () => []',
  })
  const outcome = call(root, NX)
  assert.equal(outcome.code, 0, outcome.stdout)
  const config = text(root, 'eslint.base.config.mjs')
  assert.match(config, /ai-dev-kit\/configs\/lint\/typescript\.mjs/)
  assert.match(config, /enforce-module-boundaries/)
  assert.match(config, /\.\.\.typescript\(/)
})

test('C1: standalone получает полный каркас', () => {
  const root = repo()
  const outcome = call(root, STANDALONE)

  assert.equal(outcome.code, 0, outcome.stdout)
  assert.deepEqual(outcome.report.manual ?? [], [])
  has(root,
    'src/common/logger/app-logger.module.ts', 'src/common/response/api-exception-filter.ts',
    'eslint.config.mjs', '.prettierrc', '.prettierignore', 'vitest.config.ts', 'vitest.integration.config.ts',
    'vitest.e2e.config.ts', 'src/test/vitest.setup.ts', '.husky/pre-commit', '.husky/pre-push', '.lintstagedrc.js',
    'devops/Dockerfile', 'devops/docker-compose.yml', '.dockerignore', 'Makefile', '.env.example', '.gitignore',
  )
  lacks(root, '.oxlintrc.json', 'eslint.base.config.mjs', 'CLAUDE.md')
  assert.match(text(root, 'src/main.ts'), /bufferLogs: true/)
  assert.match(text(root, 'src/app.module.ts'), /APP_FILTER/)
  assert.match(text(root, 'src/app.module.ts'), /PINO_CONFIG_ENABLED/)
  assert.doesNotMatch(text(root, 'eslint.config.mjs'), /@nx/)
  assert.doesNotMatch(text(root, 'src/common/response/api-exception-filter.ts'), /axios/i)
  assert.ok(statSync(join(root, '.husky/pre-commit')).mode & 0o100)
  const manifest = json(root, 'package.json')
  assert.equal(manifest.scripts.lint, 'eslint src')
  assert.equal(manifest.scripts.prepare, 'husky')
  assert.equal(manifest.scripts['test:e2e'], 'vitest run --config vitest.e2e.config.ts')
  assert.equal(manifest.devDependencies.oxlint, undefined)
  assert.match(text(root, 'devops/docker-compose.yml'), /context: \.\./)
  assert.match(text(root, 'devops/docker-compose.yml'), /^name: api$/m)
  assert.match(text(root, '.gitignore'), /^\/node_modules$/m)
  assert.match(text(root, '.gitignore'), /CLAUDE\.local\.md/)
  assert.match(text(root, 'AGENTS.md'), /## NestJS — базовые конвенции/)
  assert.match(text(root, 'AGENTS.md'), /## Работа со скиллами/)
  assert.ok(outcome.calls.includes('npx husky'))
})

test('C2: --with http добавляет ветку axios', () => {
  const root = repo()
  call(root, [...STANDALONE, '--with', 'http'])
  assert.match(text(root, 'src/common/response/api-exception-filter.ts'), /isAxiosError/)
})

test('C3: первое приложение Nx — цели, общие файлы и деплой', () => {
  const root = repo(NX_ROOT)
  const outcome = call(root, NX)

  assert.equal(outcome.code, 0, outcome.stdout)
  has(root,
    'eslint.base.config.mjs', 'apps/api/eslint.config.mjs', 'apps/api/vitest.config.ts', '.lintstagedrc.cjs',
    'devops/Dockerfile', 'devops/docker-compose.yml', 'devops/.env.example', 'Makefile', 'CLAUDE.md',
  )
  assert.match(text(root, 'eslint.base.config.mjs'), /enforce-module-boundaries/)
  const { targets } = json(root, 'apps/api/package.json').nx
  for (const target of ['lint', 'test', 'test:cov', 'test:integration', 'test:e2e']) assert.ok(targets[target], target)
  assert.equal(json(root, 'package.json').scripts['start:api'], 'nx run api:serve')
  assert.match(text(root, 'devops/.env.example'), /^API_PORT=3000$/m)
  assert.match(text(root, 'devops/docker-compose.yml'), /\$\{API_PORT:-3000\}/)
})

test('C4: чужие конфиги не меняются и попадают в manual, списки дополняются', () => {
  const root = repo({
    ...NX_ROOT,
    'package.json': { scripts: { prepare: 'mine' }, devDependencies: { nx: '24.1.0' } },
    'eslint.base.config.mjs': 'mine',
    '.husky/pre-commit': 'mine',
    'devops/Dockerfile': 'mine',
    'devops/docker-compose.prod.yml': 'mine',
    '.env.example': 'PORT=4000\n',
    'CLAUDE.md': '# Проект\n',
  })
  const outcome = call(root, NX)

  assert.equal(outcome.code, 0, outcome.stdout)
  for (const path of ['eslint.base.config.mjs', '.husky/pre-commit', 'devops/Dockerfile', 'devops/docker-compose.prod.yml']) {
    assert.equal(text(root, path), 'mine', path)
  }
  lacks(root, 'devops/docker-compose.yml', 'Makefile')
  const manual = outcome.report.manual as { file: string; reason: string; snippet: string }[]
  const files = manual.map(entry => entry.file)
  for (const file of ['eslint.base.config.mjs', '.husky/pre-commit', 'devops/Dockerfile', 'devops/docker-compose.yml', 'Makefile', 'package.json']) {
    assert.ok(files.includes(file), file)
  }
  assert.match(manual.find(entry => entry.file === 'devops/docker-compose.yml')!.snippet, /APP_NAME: api/)
  assert.equal(json(root, 'package.json').scripts.prepare, 'mine')
  assert.match(text(root, '.env.example'), /^PORT=4000$/m)
  assert.doesNotMatch(text(root, '.env.example'), /PORT=3000/)
  assert.match(text(root, '.env.example'), /^LOG_LEVEL=info$/m)
  assert.match(text(root, 'CLAUDE.md'), /^# Проект\n/)
  assert.match(text(root, 'CLAUDE.md'), /## NestJS/)
})

test('C4: конфиг под другим именем не перебивается новым', () => {
  const root = repo({
    ...NX_ROOT,
    'package.json': { 'lint-staged': {}, devDependencies: { nx: '24.1.0' } },
    '.prettierrc.json': {},
  })
  const outcome = call(root, NX)

  assert.equal(outcome.code, 0, outcome.stdout)
  lacks(root, '.prettierrc', '.lintstagedrc.cjs')
  const files = outcome.report.manual.map((entry: { file: string }) => entry.file)
  assert.ok(files.includes('.prettierrc'))
  assert.ok(files.includes('.lintstagedrc.cjs'))
})

test('C5: общие логгер и фильтр спрашиваются до любых изменений', () => {
  const root = repo({
    ...NX_ROOT,
    'libs/log/src/logger.module.ts': 'export class AppLoggerModule {}',
    'apps/old/src/filter.ts': 'export class AllFilter implements ExceptionFilter {}',
  })
  const outcome = call(root, NX)

  assert.equal(outcome.report.result, 'needs-input')
  assert.deepEqual(flags(outcome.report), ['--logger', '--response'])
  assert.deepEqual(outcome.calls, [])
})

test('C6: общие реализации импортируются по пути, skip оставляет подключение агенту', () => {
  const shared = repo(NX_ROOT)
  call(shared, [...NX, '--logger', '@org/log', '--response', '@org/api-response'])
  const module = text(shared, 'apps/api/src/app/app.module.ts')
  assert.match(module, /import \{ AppLoggerModule \} from '@org\/log';/)
  assert.match(module, /import \{ ApiExceptionFilter, ApiResponseInterceptor \} from '@org\/api-response';/)
  lacks(shared, 'apps/api/src/common/logger', 'apps/api/src/common/response')

  const skipped = repo(NX_ROOT)
  const outcome = call(skipped, [...NX, '--response', 'skip'])
  assert.doesNotMatch(text(skipped, 'apps/api/src/app/app.module.ts'), /APP_FILTER/)
  lacks(skipped, 'apps/api/src/common/response')
  assert.ok(outcome.report.manual.some((entry: { file: string }) => entry.file === 'apps/api/src/app/app.module.ts'))
})

test('C7: в репозитории без Nx всё в каталоге приложения, хуки — вручную', () => {
  const root = repo({ 'package.json': {} })
  const outcome = call(root, [...NX, '--dir', 'services/api'])

  assert.equal(outcome.code, 0, outcome.stdout)
  has(root, 'services/api/eslint.config.mjs', 'services/api/devops/Dockerfile', 'services/api/.env.example')
  lacks(root, '.husky', 'services/api/.husky', 'Makefile', '.env.example')
  assert.ok(outcome.report.manual.some((entry: { file: string }) => entry.file === '.husky/pre-commit'))
  assert.ok(!outcome.calls.includes('npx husky'))
})
