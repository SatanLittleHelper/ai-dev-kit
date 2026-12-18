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

  test('каталог без package.json и project.json не считается проектом', () => {
    const root = repo({ 'package.json': pkg({}, { workspaces: ['apps/*'] }), 'apps/readme/x.md': 'x' })
    assert.deepEqual(scan(root).children, [])
  })
})
