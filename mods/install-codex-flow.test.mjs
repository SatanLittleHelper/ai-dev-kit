import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

function fixture(t, config = 'model = "gpt-x"\n') {
  const root = mkdtempSync(join(tmpdir(), 'codex-install-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'project'), bin = join(root, 'bin')
  mkdirSync(join(cwd, '.codex'), { recursive: true })
  mkdirSync(bin)
  assert.equal(spawnSync('git', ['init', '-q'], { cwd }).status, 0)
  const file = join(cwd, '.codex/config.toml')
  writeFileSync(file, config)
  writeFileSync(join(bin, 'codex'), [
    '#!/bin/sh',
    'echo "$*" >> "$PR_LOG"',
    'case "$*" in',
    '  "plugin marketplace list --json") echo \'["ai-dev-kit"]\';;',
    '  "plugin add kit@ai-dev-kit") exit 0;;',
    '  *) exit 1;;',
    'esac',
  ].join('\n'), { mode: 0o755 })
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, PR_LOG: join(root, 'codex.log') }
  return {
    log: () => readFileSync(join(root, 'codex.log'), 'utf8'),
    read: () => readFileSync(file, 'utf8'),
    run: () => spawnSync('bash', [resolve('mods/install-codex-plugins.sh'), 'kit'],
      { cwd, env, encoding: 'utf8' }),
  }
}

test('I7: штатный установщик Codex не запрашивает pr-flow и не возвращает его ключ', t => {
  const f = fixture(t, 'model = "gpt-x"\n')
  assert.equal(f.run().status, 0)
  assert.doesNotMatch(f.log(), /pr-flow/)
  assert.doesNotMatch(f.read(), /pr-flow@ai-dev-kit/)
  assert.match(f.read(), /kit@ai-dev-kit/)
  // после частично выполненной миграции: pr-flow удалён, kit включён — повтор ничего не возвращает
  const before = f.read()
  assert.equal(f.run().status, 0)
  assert.equal(f.read(), before)
  assert.doesNotMatch(f.log(), /pr-flow/)
})
