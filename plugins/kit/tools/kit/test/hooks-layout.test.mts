import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { ROOT } from './sandbox.mts'

const KIT = join(ROOT, 'plugins/kit')
const HOOKS = join(KIT, 'hooks')

test('U2: хуки kit импортируют ядро только внутри плагина и исполнимы', () => {
  const files = existsSync(HOOKS) ? readdirSync(HOOKS).filter(name => /\.(ts|mts)$/.test(name) && !name.endsWith('.test.ts')) : []
  for (const required of ['register.ts', 'codex.mts', 'cli.mts', 'forgejo.mts']) assert.ok(files.includes(required), `нет plugins/kit/hooks/${required}`)
  for (const name of files) {
    const text = readFileSync(join(HOOKS, name), 'utf8')
    for (const [, spec] of text.matchAll(/from '(\.[^']+)'/g)) {
      const target = resolve(HOOKS, spec)
      assert.ok(!relative(KIT, target).startsWith('..'), `${name}: ${spec} выходит за пределы плагина`)
      assert.ok(existsSync(target), `${name}: ${spec} не существует`)
    }
  }
})
