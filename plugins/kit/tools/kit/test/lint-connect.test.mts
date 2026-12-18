import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'
import { connectLintConfigs, lintNotes } from '../src/lint-configs/connect.mts'
import { write } from './fixtures.mts'

const KIT_TS = '.claude/ai-dev-kit/configs/lint/typescript.mjs'
const KIT_GATE = '.claude/ai-dev-kit/configs/lint/eslint-version.mjs'
// один источник правды: шаг сверяется с тем же модулем, что стоит в submodule у потребителя
const GATE_SRC = readFileSync(fileURLToPath(new URL('../../../../../configs/lint/eslint-version.mjs', import.meta.url)), 'utf8')
const pkg = (deps: Record<string, string> = {}, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name: 'x', devDependencies: deps, ...extra })
const repo = (files: Record<string, string>, kit = true): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lint-connect-')))
  if (kit) {
    write(root, KIT_TS, 'export const typescript = () => []\n')
    write(root, KIT_GATE, GATE_SRC)
  }
  for (const [path, text] of Object.entries(files)) write(root, path, text)
  return root
}
const eslintInstalled = (version: string) => ({ [`node_modules/eslint/package.json`]: JSON.stringify({ name: 'eslint', version }) })
const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8')
const status = (report: ReturnType<typeof connectLintConfigs>, path: string) =>
  report.files.find(file => file.path === path)?.status
const syntaxOk = (root: string, path: string) =>
  assert.equal(spawnSync(process.execPath, ['--check', join(root, path)]).status, 0, path)
const BASE = { typescript: '5', eslint: '9', 'typescript-eslint': '8' }

describe('lint-configs: одиночный проект', () => {
  test('нет конфига: создаётся, набор по стеку, синтаксис корректен', () => {
    const root = repo({ 'package.json': pkg({ ...BASE, '@nestjs/core': '10' }) })
    const report = connectLintConfigs(root)
    assert.equal(status(report, 'eslint.config.mjs'), 'created')
    const text = read(root, 'eslint.config.mjs')
    assert.match(text, /kitTypescript\(kitRoot\)/)
    assert.match(text, /kitNestjs\(kitRoot\)/)
    assert.ok(!text.includes('kitAngular'))
    assert.ok(text.includes("'./.claude/ai-dev-kit/configs/lint/typescript.mjs'"))
    assert.match(text, /import [^\n]+;\n\nconst kitRoot/)
    syntaxOk(root, 'eslint.config.mjs')
  })

  test('повторный запуск: unchanged, файл не меняется', () => {
    const root = repo({ 'package.json': pkg(BASE) })
    connectLintConfigs(root)
    const before = read(root, 'eslint.config.mjs')
    assert.equal(status(connectLintConfigs(root), 'eslint.config.mjs'), 'unchanged')
    assert.equal(read(root, 'eslint.config.mjs'), before)
    assert.match(before, /import [^\n]+;\n\nconst kitRoot/)
  })

  test('существующий конфиг: блок вставлен, правила проекта ниже и сохранены', () => {
    const own = "export default [\n  { rules: { 'no-console': 'error' } },\n];\n"
    const root = repo({ 'package.json': pkg(BASE), 'eslint.config.mjs': own })
    assert.equal(status(connectLintConfigs(root), 'eslint.config.mjs'), 'updated')
    const text = read(root, 'eslint.config.mjs')
    assert.ok(text.indexOf('ai-dev-kit:rules:end') < text.indexOf('no-console'))
    syntaxOk(root, 'eslint.config.mjs')
  })

  test('смена стека обновляет блок', () => {
    const root = repo({ 'package.json': pkg(BASE) })
    connectLintConfigs(root)
    write(root, 'package.json', pkg({ ...BASE, '@angular/core': '19' }))
    assert.equal(status(connectLintConfigs(root), 'eslint.config.mjs'), 'updated')
    assert.match(read(root, 'eslint.config.mjs'), /kitAngular\(kitRoot\)/)
  })

  test('конфиг в другой форме и повреждённые маркеры — manual, файл не тронут', () => {
    const cjs = 'module.exports = [];\n'
    const a = repo({ 'package.json': pkg(BASE), 'eslint.config.cjs': cjs })
    const report = connectLintConfigs(a)
    assert.equal(status(report, 'eslint.config.cjs'), 'manual')
    assert.equal(read(a, 'eslint.config.cjs'), cjs)
    assert.equal(existsSync(join(a, 'eslint.config.mjs')), false)
    assert.ok(lintNotes(report).some(line => line.startsWith('eslint.config.cjs:')))

    const broken = '// ai-dev-kit:rules:start\nexport default [\n];\n'
    const b = repo({ 'package.json': pkg(BASE), 'eslint.config.mjs': broken })
    assert.equal(status(connectLintConfigs(b), 'eslint.config.mjs'), 'manual')
    assert.equal(read(b, 'eslint.config.mjs'), broken)
  })

  test('skipped: нет configs в submodule или нет typescript', () => {
    assert.equal(connectLintConfigs(repo({ 'package.json': pkg(BASE) }, false)).status, 'skipped')
    const noTs = connectLintConfigs(repo({ 'package.json': pkg({ eslint: '9' }) }))
    assert.equal(noTs.status, 'skipped')
    assert.match(noTs.reason ?? '', /typescript/)
  })

  test('package.json и lockfile не меняются', () => {
    const root = repo({ 'package.json': pkg(BASE), 'package-lock.json': '{"lockfileVersion":3}' })
    const before = [read(root, 'package.json'), read(root, 'package-lock.json')]
    connectLintConfigs(root)
    assert.deepEqual([read(root, 'package.json'), read(root, 'package-lock.json')], before)
  })
})

describe('lint-configs: монорепозиторий', () => {
  const files = {
    'package.json': pkg({ ...BASE, '@angular/core': '19', '@nestjs/core': '10' }, { workspaces: ['apps/*', 'libs/*'] }),
    'apps/web/package.json': pkg({ '@angular/core': '19' }),
    'apps/api/package.json': pkg({ '@nestjs/core': '10' }),
    'apps/api2/package.json': pkg({ '@nestjs/core': '10' }),
    'libs/util/package.json': pkg(),
  }

  test('корень получает базу, приложение — только свой стек, библиотека без стека конфига не получает', () => {
    const root = repo(files)
    const report = connectLintConfigs(root)
    const rootText = read(root, 'eslint.config.mjs')
    assert.match(rootText, /kitTypescript\(kitRoot\)/)
    assert.ok(!rootText.includes('kitAngular') && !rootText.includes('kitNestjs'))
    const web = read(root, 'apps/web/eslint.config.mjs')
    assert.match(web, /kitAngular\(kitRoot\)/)
    assert.ok(!web.includes('kitNestjs'))
    assert.ok(web.includes("import kitBase from '../../eslint.config.mjs';"))
    assert.ok(web.includes("new URL('../../', import.meta.url)"))
    assert.ok(web.includes("'../../.claude/ai-dev-kit/configs/lint/angular.mjs'"))
    for (const app of ['api', 'api2']) {
      const text = read(root, `apps/${app}/eslint.config.mjs`)
      assert.match(text, /kitNestjs\(kitRoot\)/)
      assert.ok(!text.includes('kitAngular'))
    }
    assert.equal(existsSync(join(root, 'libs/util/eslint.config.mjs')), false)
    assert.equal(status(report, 'apps/web/eslint.config.mjs'), 'created')
    for (const path of ['apps/web', 'apps/api', 'apps/api2', '.']) syntaxOk(root, join(path, 'eslint.config.mjs'))
  })

  test('существующий конфиг приложения: вставляется только набор, kitBase не добавляется', () => {
    const root = repo({ ...files, 'apps/api/eslint.config.mjs': "export default [\n  { ignores: ['dist'] },\n];\n" })
    connectLintConfigs(root)
    const text = read(root, 'apps/api/eslint.config.mjs')
    assert.match(text, /kitNestjs\(kitRoot\)/)
    assert.ok(!text.includes('kitBase'))
    assert.equal(status(connectLintConfigs(root), 'apps/api/eslint.config.mjs'), 'unchanged')
  })

  test('созданный конфиг приложения при повторном запуске остаётся с kitBase', () => {
    const root = repo(files)
    connectLintConfigs(root)
    assert.equal(status(connectLintConfigs(root), 'apps/web/eslint.config.mjs'), 'unchanged')
  })

  test('Nx: приложение без package.json и два стека в корне — manual, файл не создаётся', () => {
    const root = repo({
      'package.json': pkg({ ...BASE, '@angular/core': '19', '@nestjs/core': '10' }),
      'nx.json': '{}',
      'apps/a/project.json': '{}',
    })
    const report = connectLintConfigs(root)
    assert.equal(status(report, 'apps/a/eslint.config.mjs'), 'manual')
    assert.equal(existsSync(join(root, 'apps/a/eslint.config.mjs')), false)
  })
})

describe('lint-configs: версия ESLint и пред-валидация набора', () => {
  test('ESLint 10 в node_modules: файлы пишутся как обычно', () => {
    const root = repo({ 'package.json': pkg(BASE), ...eslintInstalled('10.13.0') })
    assert.equal(status(connectLintConfigs(root), 'eslint.config.mjs'), 'created')
    syntaxOk(root, 'eslint.config.mjs')
  })

  test('COMPACT: существующий конфиг в компактной форме — updated, правила проекта сохранены', () => {
    const own = "import own from './own.config.mjs';\n\nexport default [...own];\n"
    const root = repo({ 'package.json': pkg(BASE), 'eslint.config.mjs': own })
    assert.equal(status(connectLintConfigs(root), 'eslint.config.mjs'), 'updated')
    const text = read(root, 'eslint.config.mjs')
    assert.ok(text.indexOf('ai-dev-kit:rules:end') < text.indexOf('...own];'))
    syntaxOk(root, 'eslint.config.mjs')
    assert.equal(status(connectLintConfigs(root), 'eslint.config.mjs'), 'unchanged')
  })

  test('наборы не поддерживают версию ESLint: manual, линт-файлы не записаны, Prettier не затронут', () => {
    const own = 'export default [\n];\n'
    const root = repo({
      'package.json': pkg({ ...BASE, prettier: '3' }, { workspaces: ['apps/*'] }),
      'apps/web/package.json': pkg({ '@nestjs/core': '10' }),
      'eslint.config.mjs': own,
      ...eslintInstalled('8.57.1'),
    })
    const report = connectLintConfigs(root)
    assert.equal(status(report, 'eslint.config.mjs'), 'manual')
    assert.equal(status(report, 'apps/web/eslint.config.mjs'), 'manual')
    assert.equal(read(root, 'eslint.config.mjs'), own)
    assert.equal(existsSync(join(root, 'apps/web/eslint.config.mjs')), false)
    assert.equal(status(report, 'prettier.config.mjs'), 'created')
    assert.ok(lintNotes(report).some(line => line.includes('ESLint 8.57.1')))
  })

  test('ESLint не установлен (нет node_modules): проверка пропускается, пишутся hint-строки', () => {
    const root = repo({ 'package.json': pkg({ typescript: '5', '@angular/core': '19' }) })
    assert.equal(status(connectLintConfigs(root), 'eslint.config.mjs'), 'created')
  })
})

describe('lint-configs: замечания ревью', () => {
  const monorepo = {
    'package.json': pkg({ ...BASE }, { workspaces: ['apps/*'] }),
    'apps/x/package.json': pkg({ '@nestjs/core': '10' }),
  }

  test('корневой конфиг в manual: новый конфиг приложения не импортирует корневой', () => {
    const root = repo({ ...monorepo, 'eslint.config.cjs': 'module.exports = [];\n' })
    const report = connectLintConfigs(root)
    assert.equal(status(report, 'eslint.config.cjs'), 'manual')
    const app = read(root, 'apps/x/eslint.config.mjs')
    assert.ok(!app.includes('kitBase'))
    assert.match(app, /kitNestjs\(kitRoot\)/)
  })

  test('слово kitBase в комментарии пользователя не считается блоком base', () => {
    const own = "// про kitBase\nexport default [\n];\n"
    const root = repo({ ...monorepo, 'apps/x/eslint.config.mjs': own })
    connectLintConfigs(root)
    assert.ok(!read(root, 'apps/x/eslint.config.mjs').includes('import kitBase'))
  })

  test('неподдержанный шаблон workspaces попадает в заметки', () => {
    const root = repo({ 'package.json': pkg(BASE, { workspaces: ['packages/*/apps/*'] }) })
    const report = connectLintConfigs(root)
    assert.deepEqual(report.unsupported, ['packages/*/apps/*'])
    assert.ok(lintNotes(report).some(line => line.includes('packages/*/apps/*')))
  })

  test('недоступная для записи цель — ошибка с путём', { skip: process.getuid?.() === 0 }, () => {
    const root = repo({ ...monorepo })
    chmodSync(join(root, 'apps/x'), 0o555)
    try {
      assert.throws(() => connectLintConfigs(root), /не удалось записать apps\/x\/eslint\.config\.mjs/)
    } finally {
      chmodSync(join(root, 'apps/x'), 0o755)
    }
  })
})

describe('lint-configs: Prettier и зависимости', () => {
  test('prettier в зависимостях и конфига нет — создаётся prettier.config.mjs', () => {
    const root = repo({ 'package.json': pkg({ ...BASE, prettier: '3' }) })
    assert.equal(status(connectLintConfigs(root), 'prettier.config.mjs'), 'created')
    assert.match(read(root, 'prettier.config.mjs'), /\.\.\.kitPrettier,/)
    syntaxOk(root, 'prettier.config.mjs')
  })

  test('.prettierrc — manual; нет prettier в зависимостях — файл не упоминается', () => {
    const a = repo({ 'package.json': pkg({ ...BASE, prettier: '3' }), '.prettierrc': '{}' })
    assert.equal(status(connectLintConfigs(a), 'prettier.config.mjs'), 'manual')
    assert.equal(existsSync(join(a, 'prettier.config.mjs')), false)
    const b = repo({ 'package.json': pkg(BASE) })
    assert.equal(status(connectLintConfigs(b), 'prettier.config.mjs'), undefined)
  })

  test('существующий prettier.config.mjs: блок вставлен, свои опции сохранены', () => {
    const root = repo({
      'package.json': pkg({ ...BASE, prettier: '3' }),
      'prettier.config.mjs': 'export default {\n  semi: false,\n};\n',
    })
    assert.equal(status(connectLintConfigs(root), 'prettier.config.mjs'), 'updated')
    const text = read(root, 'prettier.config.mjs')
    assert.ok(text.indexOf('ai-dev-kit:rules:end') < text.indexOf('semi: false'))
    syntaxOk(root, 'prettier.config.mjs')
  })

  test('недостающие зависимости попадают в install; при полном наборе пусто', () => {
    const missing = connectLintConfigs(repo({ 'package.json': pkg({ typescript: '5', '@angular/core': '19' }) }))
    assert.deepEqual(missing.install, ['npm install -D eslint@10 typescript-eslint', 'npm install -D angular-eslint'])
    const full = connectLintConfigs(repo({ 'package.json': pkg(BASE) }))
    assert.deepEqual(full.install, [])
  })
})
