import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const plugin = resolve('plugins/kit')
const body = '🟢 **Серьёзность: Лёгкие** — документация\n\n## Что сделано\n- Обновлено\n'
const COMMANDS = [
  'gh pr create --base main --body-file body.md',
  'curl -X POST https://git.example/api/v1/repos/o/r/pulls -d @pr.json',
]

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pr-flow codex ci '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'body.md'), body)
  writeFileSync(join(dir, 'pr.json'), JSON.stringify({ base: 'main', body }))
  return dir
}
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'core.hooksPath=/dev/null', ...args], { cwd })
function repo(t) {
  const dir = directory(t)
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init')
  return dir
}
function addWorkflow(dir) {
  mkdirSync(join(dir, '.github/workflows'), { recursive: true })
  writeFileSync(join(dir, '.github/workflows/test.yml'), 'on: pull_request\n')
  git(dir, 'add', '.github')
  git(dir, 'commit', '-q', '-m', 'ci')
}
function hook(dir, command) {
  const out = spawnSync(process.execPath, [join(plugin, 'hooks/codex.mts')], {
    cwd: dir, encoding: 'utf8',
    input: JSON.stringify({ cwd: dir, hook_event_name: 'PreToolUse', tool_input: { command } }),
  })
  assert.equal(out.status, 0, out.stderr)
  return JSON.parse(out.stdout)
}
const validate = dir => spawnSync('/bin/sh', [join(plugin, 'hooks/validate.sh'), 'main', 'body.md'], { cwd: dir, encoding: 'utf8' })

test('I5 validate.sh при сбое git предупреждает и проходит', t => {
  const out = validate(directory(t))
  assert.equal(out.status, 0, out.stderr)
  assert.match(out.stderr, /наличие CI не проверено/)
})

test('I6 хуки при сбое git пропускают молча', t => {
  const dir = directory(t)
  for (const command of COMMANDS) assert.deepEqual(hook(dir, command), {}, command)
})

test('I7 хук Codex отклоняет gh и curl без CI', t => {
  const dir = repo(t)
  for (const command of COMMANDS) {
    const answer = hook(dir, command).hookSpecificOutput
    assert.equal(answer?.permissionDecision, 'deny', command)
    assert.match(answer.permissionDecisionReason, /CI в проекте не найден/)
  }
  addWorkflow(dir)
  for (const command of COMMANDS) assert.deepEqual(hook(dir, command), {}, command)
})

test('I9 validate.sh отказывает без CI', t => {
  const dir = repo(t)
  const refused = validate(dir)
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /CI в проекте не найден/)
  addWorkflow(dir)
  assert.equal(validate(dir).status, 0)
})
