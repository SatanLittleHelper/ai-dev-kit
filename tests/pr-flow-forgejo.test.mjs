import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const WRAPPERS = ['mods/pr-flow/forgejo.mts', 'plugins/pr-flow-codex/forgejo.mts', 'mods/pr-flow-opencode/forgejo.mts']
const good = '🟢 **Серьёзность: Лёгкие** — документация\n\n## Что сделано\n- x\n'

function fixture(t, wrapper, names) {
  assert.ok(existsSync(wrapper), `Отсутствует Forgejo-обёртка ${wrapper}`)
  const root = mkdtempSync(join(tmpdir(), 'pr-flow forgejo '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  // Плагины Claude Code и Codex ставятся отдельной папкой; обёртка OpenCode живёт в сабмодуле и берёт файлы кита.
  const own = wrapper.slice(0, wrapper.lastIndexOf('/'))
  for (const dir of own === 'mods/pr-flow-opencode' ? [own, 'plugins/kit/tools'] : [own]) {
    cpSync(dir, join(root, 'kit', dir), { recursive: true, filter: source => !source.endsWith('node_modules') })
  }
  // Сабмодуль наследует тип модулей от package.json проекта-потребителя.
  writeFileSync(join(root, 'package.json'), '{ "type": "commonjs" }')
  const bin = join(root, 'bin'), cwd = join(root, 'repo'), log = join(root, 'requests')
  mkdirSync(bin); mkdirSync(cwd)
  const diff = names === undefined ? 'exit 1' : `printf '${names}'`
  writeFileSync(join(bin, 'git'), `#!/bin/sh
case "$*" in
  "remote get-url origin") echo "http://127.0.0.1:12345/team/app.git" ;;
  "diff --name-status -M origin/main...HEAD") ${diff} ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
  const fetchStub = join(root, 'fetch.mjs')
  writeFileSync(fetchStub, `import { appendFileSync } from 'node:fs'
globalThis.fetch = async (url, init) => {
  appendFileSync(process.env.LOG, init.method + '\\n')
  return Response.json({ number: 1, html_url: 'http://127.0.0.1:12345/team/app/pulls/1' })
}
`)
  writeFileSync(join(cwd, 'draft.json'), JSON.stringify({ base: 'main', head: 'topic', title: 't', body: good }))
  const out = spawnSync(process.execPath, ['--import', fetchStub, join(root, 'kit', wrapper), 'pr', 'create', '--file', 'draft.json', '--confirm'], {
    cwd, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOG: log, FORGEJO_TOKEN: 'fixture' },
  })
  return { out, requests: existsSync(log) ? readFileSync(log, 'utf8') : '' }
}

for (const wrapper of WRAPPERS) {
  test(`U12: ${wrapper} не отправляет черновик с заниженной серьёзностью`, t => {
    const { out, requests } = fixture(t, wrapper, 'M\\tdb/migrations/1.sql\\n')
    assert.equal(out.status, 2, out.stderr)
    assert.match(out.stderr, /Серьёзные/)
    assert.equal(requests, '')
  })
  test(`U13: ${wrapper} отправляет корректный черновик без диффа`, t => {
    const { out, requests } = fixture(t, wrapper, undefined)
    assert.equal(out.status, 0, out.stderr)
    assert.match(out.stderr, /Не удалось/)
    assert.equal(requests, 'POST\n')
  })
}
