import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { scan } from '../src/lint-configs/workspace.mts'
import { write } from './fixtures.mts'

const pkg = (deps: Record<string, string> = {}, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name: 'x', devDependencies: deps, ...extra })
const repo = (files: Record<string, string>): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lint-ws-')))
  for (const [path, text] of Object.entries(files)) write(root, path, text)
  return root
}
const rels = (root: string) => scan(root).children.map(child => [child.rel, child.stacks, child.ambiguous])

describe('lint-configs: поиск проектов', () => {
  test('одиночный проект: стек из корня, детей нет', () => {
    const ws = scan(repo({ 'package.json': pkg({ '@nestjs/core': '10', typescript: '5' }) }))
    assert.deepEqual(ws.rootStacks, ['nestjs'])
    assert.deepEqual(ws.children, [])
    assert.ok(ws.deps.has('typescript'))
  })

  test('npm workspaces: стек каждого приложения из его package.json, библиотека без стека', () => {
    const root = repo({
      'package.json': pkg({ typescript: '5', '@angular/core': '19' }, { workspaces: ['apps/*', 'libs/*'] }),
      'apps/web/package.json': pkg({ '@angular/core': '19' }),
      'apps/api/package.json': pkg({ '@nestjs/core': '10' }),
      'apps/api2/package.json': pkg({ '@nestjs/core': '10' }),
      'libs/util/package.json': pkg(),
      'apps/web/node_modules/x/package.json': pkg(),
    })
    assert.deepEqual(rels(root), [
      ['apps/api', ['nestjs'], false], ['apps/api2', ['nestjs'], false], ['apps/web', ['angular'], false],
      ['libs/util', [], false],
    ])
  })

  test('pnpm-workspace.yaml', () => {
    const root = repo({
      'package.json': pkg({ typescript: '5' }),
      'pnpm-workspace.yaml': "packages:\n  - 'services/*'\ncatalog:\n  - nope\n",
      'services/a/package.json': pkg({ '@nestjs/core': '10' }),
    })
    assert.deepEqual(rels(root), [['services/a', ['nestjs'], false]])
  })

  test('pnpm-workspace.yaml с инлайн-массивом', () => {
    const root = repo({
      'package.json': pkg({ typescript: '5' }),
      'pnpm-workspace.yaml': "packages: ['services/*', \"tools/cli\"]\n",
      'services/a/package.json': pkg({ '@nestjs/core': '10' }),
      'tools/cli/package.json': pkg(),
    })
    assert.deepEqual(rels(root), [['services/a', ['nestjs'], false], ['tools/cli', [], false]])
  })

  test('сложные шаблоны не разбираются молча: попадают в unsupported', () => {
    const root = repo({ 'package.json': pkg({}, { workspaces: ['packages/*/apps/*', 'apps/*'] }), 'apps/a/package.json': pkg() })
    const ws = scan(root)
    assert.deepEqual(ws.unsupported, ['packages/*/apps/*'])
    assert.equal(ws.children.length, 1)
  })

  test('Nx без package.json у приложения: один стек корня наследуется', () => {
    const root = repo({
      'package.json': pkg({ typescript: '5', '@nestjs/core': '10' }),
      'nx.json': '{}',
      'apps/a/project.json': '{}',
    })
    assert.deepEqual(rels(root), [['apps/a', ['nestjs'], false]])
  })

  test('Nx без package.json у приложения и два стека в корне — неоднозначность', () => {
    const root = repo({
      'package.json': pkg({ typescript: '5', '@nestjs/core': '10', '@angular/core': '19' }),
      'nx.json': '{}',
      'apps/a/project.json': '{}',
    })
    assert.deepEqual(rels(root), [['apps/a', [], true]])
  })

  test('Nx без package.json: стек из project.json, когда в корне оба стека', () => {
    const root = repo({
      'package.json': pkg({ typescript: '5', '@nestjs/core': '10', '@angular/core': '19' }),
      'nx.json': '{}',
      'apps/web/project.json': JSON.stringify({ targets: { build: { executor: '@angular/build:application' } } }),
      'apps/admin/project.json': JSON.stringify({ targets: { build: { builder: '@angular-devkit/build-angular:application' } } }),
    })
    assert.deepEqual(rels(root), [['apps/admin', ['angular'], false], ['apps/web', ['angular'], false]])
  })

  test('Nx без package.json: Nest по nest-cli.json, когда executor\'ы нестековые', () => {
    const root = repo({
      'package.json': pkg({ typescript: '5', '@nestjs/core': '10', '@angular/core': '19' }),
      'nx.json': '{}',
      'apps/api/project.json': JSON.stringify({ targets: { build: { executor: '@nx/webpack:webpack' } } }),
      'apps/api/nest-cli.json': '{}',
    })
    assert.deepEqual(rels(root), [['apps/api', ['nestjs'], false]])
  })

  test('Nx без package.json: смешанные executor\'ы одного project.json — неоднозначность', () => {
    const root = repo({
      'package.json': pkg({ typescript: '5', '@nestjs/core': '10', '@angular/core': '19' }),
      'nx.json': '{}',
      'apps/a/project.json': JSON.stringify({
        targets: {
          build: { executor: '@nx/nest:build' },
          test: { executor: '@angular-devkit/build-angular:karma' },
        },
      }),
    })
    assert.deepEqual(rels(root), [['apps/a', [], true]])
  })

  test('project.json в формате JSONC (комментарии Nx) разбирается', () => {
    const root = repo({
      'package.json': pkg({ typescript: '5', '@nestjs/core': '10', '@angular/core': '19' }),
      'nx.json': '{}',
      'apps/a/project.json': '{\n  // "test" отключён\n  "targets": { "build": { "executor": "@angular/build:application", }, },\n}\n',
    })
    assert.deepEqual(rels(root), [['apps/a', ['angular'], false]])
  })

  test('свой package.json сильнее project.json: стек только из зависимостей', () => {
    const root = repo({
      'package.json': pkg({ typescript: '5', '@angular/core': '19' }, { workspaces: ['apps/*'] }),
      'apps/a/package.json': pkg({ '@nestjs/core': '10' }),
      'apps/a/project.json': JSON.stringify({ targets: { build: { executor: '@angular/build:application' } } }),
    })
    assert.deepEqual(rels(root), [['apps/a', ['nestjs'], false]])
  })

  const both = { 'package.json': pkg({ typescript: '5', '@nestjs/core': '10', '@angular/core': '19' }), 'nx.json': '{}' }

  test('Nx: стек по тегу platform:node, когда executor его не выдал', () => {
    const root = repo({ ...both, 'apps/api/project.json': JSON.stringify({ tags: ['type:app', 'platform:node'], targets: { build: { command: 'tsc -p apps/api' } } }) })
    assert.deepEqual(rels(root), [['apps/api', ['nestjs'], false]])
  })

  test('Nx: e2e-приложение (Playwright) пропускается без стека и без manual', () => {
    const root = repo({ ...both, 'apps/web-e2e/project.json': '{}', 'apps/web-e2e/playwright.config.ts': 'export default {}' })
    assert.deepEqual(rels(root), [['apps/web-e2e', [], false]])
  })

  test('Nx: e2e по имени проекта, когда конфиг и executor в корне', () => {
    const root = repo({ ...both, 'apps/web-e2e/project.json': JSON.stringify({ targets: { e2e: { command: 'playwright test --config playwright.config.ts' } } }) })
    assert.deepEqual(rels(root), [['apps/web-e2e', [], false]])
  })

  test('Nx: e2e по имени таргета и упоминанию playwright/cypress в project.json', () => {
    const a = repo({ ...both, 'apps/website-test/project.json': JSON.stringify({ name: 'website-test', targets: { e2e: { command: 'npx cypress run' } } }) })
    assert.deepEqual(rels(a), [['apps/website-test', [], false]])
    const b = repo({ ...both, 'apps/site/project.json': JSON.stringify({ targets: { test: { executor: '@nx/webpack:webpack' } }, implicitDependencies: ['playwright'] }) })
    assert.deepEqual(rels(b), [['apps/site', [], false]])
  })

  test('каталог без package.json и project.json не считается проектом', () => {
    const root = repo({ 'package.json': pkg({}, { workspaces: ['apps/*'] }), 'apps/readme/x.md': 'x' })
    assert.deepEqual(scan(root).children, [])
  })
})
