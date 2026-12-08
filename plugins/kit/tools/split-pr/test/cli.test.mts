import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { run } from '../cli/run.mts'
import { processRunner } from '../src/core.mts'
import type { Runner } from '../src/core.mts'

const temp = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'split-pr-')))
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const write = (root: string, rel: string, text = `${rel}\n`): void => {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}
const read = (root: string, rel: string): string => readFileSync(join(root, rel), 'utf8')
const STATE = '.claude/pr-split/feat-state.json'
const PLAN = '.claude/pr-split/feat-plan.md'
const state = (root: string) => JSON.parse(read(root, STATE))
const files = (block: { files: { logic: string[]; assets: string[] } }): string[] => [...block.files.logic, ...block.files.assets].sort()
const committed = (root: string, ref = 'HEAD'): string[] =>
  git(root, 'diff-tree', '--no-commit-id', '--name-only', '-r', '--no-renames', ref).split('\n').sort()

function repo(base: Record<string, string> = { 'a.ts': 'a\n', 'gone.ts': 'gone\n' }): string {
  const root = temp()
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.email', 't@example.com')
  git(root, 'config', 'user.name', 'T')
  git(root, 'config', 'core.hooksPath', '.git/hooks')
  for (const [path, text] of Object.entries(base)) write(root, path, text)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'base')
  git(root, 'switch', '-q', '-c', 'feat')
  return root
}

function cli(root: string, argv: string[], extra: { env?: NodeJS.ProcessEnv; runner?: Runner } = {}) {
  let text = ''
  const code = run(argv, { cwd: root, out: value => { text += value }, ...extra })
  return { code, body: JSON.parse(text) }
}

function ok(root: string, ...argv: string[]) {
  const result = cli(root, argv)
  assert.equal(result.code, 0, JSON.stringify(result.body))
  return result.body
}

function input(root: string, blocks: string[][], name = '.claude/pr-split/input.json'): string {
  write(root, name, JSON.stringify(blocks.map((list, i) => ({ commitMessage: `Сообщение ${i + 1}`, reason: `Причина ${i + 1}`, files: list }))))
  return name
}

function dirty(root: string, ...paths: string[]): void {
  for (const path of paths) write(root, path, `new ${path}\n`)
}

function approved(blocks: string[][], base?: Record<string, string>): string {
  const root = repo(base)
  dirty(root, ...blocks.flat())
  ok(root, 'init', '--base', 'main')
  ok(root, 'plan', input(root, blocks))
  ok(root, 'approve')
  return root
}

function hook(root: string, script: string): void {
  write(root, '.git/hooks/pre-commit', `#!/bin/sh\n${script}\n`)
  chmodSync(join(root, '.git/hooks/pre-commit'), 0o755)
}

function passBlock(root: string, url: string) {
  ok(root, 'commit')
  ok(root, 'reviewed')
  return ok(root, 'record-pr', url)
}

test('I1 init сохраняет весь diff и не трогает рабочую копию', () => {
  const root = repo()
  write(root, 'a.ts', 'changed\n')
  rmSync(join(root, 'gone.ts'))
  write(root, 'new.ts')
  const before = git(root, 'status', '--porcelain', '-uall')
  ok(root, 'init', '--base', 'main')
  assert.equal(git(root, 'status', '--porcelain', '-uall', '--', '.', ':(exclude).claude/pr-split'), before)
  assert.equal(git(root, 'diff', '--cached', '--name-only'), '')
  assert.equal(git(root, 'branch', '--show-current'), 'feat')
  assert.deepEqual(git(root, 'diff', '--name-status', 'HEAD', 'feat_backup').split('\n').sort(), ['A\tnew.ts', 'D\tgone.ts', 'M\ta.ts'])
})

test('I2 init не перезаписывает backup', () => {
  const root = repo()
  git(root, 'branch', 'feat_backup')
  const sha = git(root, 'rev-parse', 'feat_backup')
  write(root, 'new.ts')
  assert.equal(cli(root, ['init', '--base', 'main']).code, 2)
  assert.equal(git(root, 'rev-parse', 'feat_backup'), sha)
  assert.equal(existsSync(join(root, STATE)), false)
})

test('I3 новые каталоги и служебный каталог', () => {
  const root = repo()
  write(root, 'old-commit.ts')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'work')
  write(root, 'dir/one.ts')
  write(root, 'dir/two.ts')
  write(root, '.claude/pr-split/junk.txt')
  ok(root, 'init', '--base', 'main')
  assert.deepEqual(state(root).originalFiles, ['dir/one.ts', 'dir/two.ts'])
  assert.equal(git(root, 'ls-tree', '-r', '--name-only', 'feat_backup', '.claude'), '')
})

test('I4 и I5 непустой индекс требует решения, --unstage продолжает', () => {
  const root = repo()
  write(root, 'a.ts', 'staged\n')
  git(root, 'add', 'a.ts')
  const first = cli(root, ['init', '--base', 'main'])
  assert.equal(first.code, 2)
  assert.equal(first.body.result, 'needs-input')
  assert.ok(first.body.question && first.body.options.length >= 2)
  assert.equal(git(root, 'diff', '--cached', '--name-only'), 'a.ts')
  assert.equal(git(root, 'branch', '--list', 'feat_backup'), '')
  assert.equal(existsSync(join(root, STATE)), false)
  write(root, 'a.ts', 'worktree\n')
  assert.equal(cli(root, ['init', '--base', 'main', '--unstage']).code, 2)
  assert.equal(git(root, 'show', ':a.ts'), 'staged')
  write(root, 'a.ts', 'staged\n')
  git(root, 'rm', '-q', '--cached', 'gone.ts')
  assert.equal(cli(root, ['init', '--base', 'main', '--unstage']).code, 2)
  assert.equal(git(root, 'ls-files', 'gone.ts'), '')
  git(root, 'reset', '-q', '--', 'gone.ts')
  write(root, '.gitignore', 'forced.ts\n')
  write(root, 'forced.ts')
  git(root, 'add', '-f', 'forced.ts')
  ok(root, 'init', '--base', 'main', '--unstage')
  assert.equal(git(root, 'show', 'feat_backup:forced.ts'), 'forced.ts')
  assert.ok(state(root).originalFiles.includes('forced.ts'))
  assert.equal(git(root, 'diff', '--cached', '--name-only'), '')
  assert.equal(read(root, 'a.ts'), 'staged\n')
})

test('I6 отклонённый план ничего не пишет', () => {
  const root = repo()
  const many = Array.from({ length: 16 }, (_, i) => `m${i}.ts`)
  dirty(root, 'x.ts', ...many)
  ok(root, 'init', '--base', 'main')
  const before = read(root, STATE)
  const all = [...many, 'x.ts']
  const bad: Record<string, unknown>[][] = [
    [{ commitMessage: 'm', files: many, capExceededReason: 'c' }],
    [{ commitMessage: 'm', files: all, capExceededReason: 'c' }, { commitMessage: 'm', files: ['x.ts'] }],
    [{ commitMessage: 'm', files: [...all, 'nope.ts'], capExceededReason: 'c' }],
    [{ commitMessage: ' ', files: all, capExceededReason: 'c' }],
    [{ commitMessage: 'm', files: all }],
  ]
  for (const blocks of bad) {
    write(root, '.claude/pr-split/bad.json', JSON.stringify(blocks))
    assert.equal(cli(root, ['plan', '.claude/pr-split/bad.json']).code, 2)
    assert.equal(read(root, STATE), before)
    assert.equal(existsSync(join(root, PLAN)), false)
  }
})

test('I7 принятый план и согласование', () => {
  const root = repo()
  dirty(root, 'x.ts', 'y.ts', 'README.md')
  ok(root, 'init', '--base', 'main')
  ok(root, 'plan', input(root, [['y.ts'], ['x.ts', 'README.md']], 'split-input.json'))
  const planned = state(root)
  assert.deepEqual(planned.blocks.map(files), [['y.ts'], ['README.md', 'x.ts']])
  assert.deepEqual(planned.blocks.map((b: { commitMessage: string; status: string }) => [b.commitMessage, b.status]), [['Сообщение 1', 'planned'], ['Сообщение 2', 'planned']])
  assert.deepEqual([...planned.unassignedFiles].sort(), [...planned.originalFiles].sort())
  for (const part of ['x.ts', 'y.ts', 'README.md', 'Сообщение 2', 'Причина 1']) assert.ok(read(root, PLAN).includes(part), part)
  ok(root, 'approve')
  const done = state(root)
  assert.deepEqual(done.blocks.map(files), planned.blocks.map(files))
  assert.deepEqual(done.unassignedFiles, [])
  assert.deepEqual(done.blocks.flatMap(files).sort(), [...done.originalFiles].sort())
  assert.ok(done.blocks.every((b: { status: string }) => b.status === 'approved'))
  assert.equal(existsSync(join(root, PLAN)), false)
})

test('I8 занятая ветка будущего блока', () => {
  const root = repo()
  dirty(root, 'x.ts', 'y.ts')
  git(root, 'branch', 'feat-2', 'main')
  write(root, 'other.ts')
  ok(root, 'init', '--base', 'main')
  const result = cli(root, ['plan', input(root, [['x.ts'], ['y.ts', 'other.ts']])])
  assert.equal(result.code, 2)
  assert.match(result.body.message, /feat-2/)
})

test('I9 коммитится только текущий блок', () => {
  const root = repo({ 'old.ts': 'one\ntwo\nthree\n', 'gone.ts': 'gone\n', 'app/i.ts': 'i\n' })
  renameSync(join(root, 'old.ts'), join(root, 'renamed.ts'))
  rmSync(join(root, 'gone.ts'))
  dirty(root, 'with space.ts', 'app/[id].ts', 'app/i.ts', 'constructor')
  ok(root, 'init', '--base', 'main')
  ok(root, 'plan', input(root, [['renamed.ts', 'gone.ts', 'with space.ts', 'app/[id].ts', 'constructor'], ['app/i.ts']]))
  ok(root, 'approve')
  ok(root, 'commit')
  assert.deepEqual(committed(root), ['app/[id].ts', 'constructor', 'gone.ts', 'old.ts', 'renamed.ts', 'with space.ts'])
  assert.equal(git(root, 'log', '-1', '--format=%s'), 'Сообщение 1')
  assert.equal(git(root, 'diff', '--name-only'), 'app/i.ts')
})

test('I10 предусловия commit', () => {
  const root = repo()
  dirty(root, 'x.ts', 'y.ts')
  ok(root, 'init', '--base', 'main')
  ok(root, 'plan', input(root, [['x.ts'], ['y.ts']]))
  const head = git(root, 'rev-parse', 'HEAD')
  assert.equal(cli(root, ['commit']).code, 2)
  ok(root, 'approve')
  git(root, 'switch', '-q', '-c', 'elsewhere')
  assert.equal(cli(root, ['commit']).code, 2)
  git(root, 'switch', '-q', 'feat')
  git(root, 'add', 'y.ts')
  assert.equal(cli(root, ['commit']).code, 2)
  assert.equal(git(root, 'rev-parse', 'HEAD'), head)
})

test('I11 hook добавил лишний файл', () => {
  const root = approved([['x.ts']])
  hook(root, 'echo h > extra.ts && git add extra.ts')
  const result = cli(root, ['commit'])
  assert.equal(result.code, 1)
  assert.deepEqual(result.body.extra, ['extra.ts'])
  assert.equal(git(root, 'log', '-1', '--format=%s'), 'Сообщение 1')
  assert.equal(cli(root, ['reviewed']).code, 2)
})

test('I12 amend с правками после ревью', () => {
  const root = approved([['x.ts'], ['y.ts']])
  ok(root, 'commit')
  ok(root, 'reviewed')
  write(root, 'x.ts', 'fixed\n')
  write(root, 'helper.ts')
  hook(root, 'touch .git/hook-ran')
  assert.equal(existsSync(join(root, '.git/hook-ran')), false)
  ok(root, 'commit', '--amend', '--add', 'helper.ts')
  assert.equal(git(root, 'rev-list', '--count', 'main..HEAD'), '1')
  assert.deepEqual(committed(root), ['helper.ts', 'x.ts'])
  assert.equal(git(root, 'log', '-1', '--format=%s'), 'Сообщение 1')
  assert.equal(state(root).blocks[0].status, 'committed')
  assert.equal(existsSync(join(root, '.git/hook-ran')), true)
})

test('I13 amend не берёт файл другого блока', () => {
  const root = approved([['x.ts'], ['y.ts']])
  ok(root, 'commit')
  const head = git(root, 'rev-parse', 'HEAD')
  assert.equal(cli(root, ['commit', '--amend', '--add', 'y.ts']).code, 2)
  assert.equal(cli(root, ['commit', '--amend', '--add', '.claude/pr-split/feat-state.json']).code, 2)
  assert.equal(git(root, 'rev-parse', 'HEAD'), head)
})

test('I14 amend без --add берёт только файлы блока', () => {
  const root = approved([['x.ts'], ['y.ts']])
  ok(root, 'commit')
  write(root, 'x.ts', 'fixed\n')
  write(root, 'y.ts', 'later\n')
  write(root, 'stray.ts')
  ok(root, 'commit', '--amend')
  assert.deepEqual(committed(root), ['x.ts'])
  assert.equal(git(root, 'show', 'HEAD:x.ts'), 'fixed')
  assert.equal(state(root).blocks[0].status, 'committed')
  assert.ok(existsSync(join(root, 'stray.ts')))
  assert.equal(read(root, 'y.ts'), 'later\n')
})

test('I15 стек от первого блока до завершения', () => {
  const root = approved([['x.ts'], ['y.ts']])
  passBlock(root, 'https://example.com/pr/1')
  assert.equal(git(root, 'branch', '--show-current'), 'feat-2')
  assert.equal(git(root, 'rev-parse', 'feat-2'), git(root, 'rev-parse', 'feat'))
  const last = passBlock(root, 'https://example.com/pr/2')
  assert.deepEqual(last.pullRequests.map((p: { url: string }) => p.url), ['https://example.com/pr/1', 'https://example.com/pr/2'])
  assert.equal(existsSync(join(root, STATE)), false)
  assert.notEqual(git(root, 'branch', '--list', 'feat_backup'), '')
})

test('I16 порядок шагов блока', () => {
  const root = approved([['x.ts'], ['y.ts']])
  ok(root, 'commit')
  const before = read(root, STATE)
  assert.equal(cli(root, ['record-pr', 'https://example.com/pr/1']).code, 2)
  assert.equal(read(root, STATE), before)
  assert.equal(git(root, 'branch', '--show-current'), 'feat')
  ok(root, 'reviewed')
  git(root, 'commit', '-q', '--allow-empty', '-m', 'extra')
  assert.equal(ok(root, 'status').next, 'review-again')
  assert.equal(cli(root, ['record-pr', 'https://example.com/pr/1']).code, 2)
  git(root, 'reset', '-q', '--soft', 'HEAD^')
  git(root, 'commit', '-q', '--amend', '--no-edit', '--date=2000-01-01T00:00:00')
  ok(root, 'reviewed')
  ok(root, 'record-pr', 'https://example.com/pr/1')
})

test('I17 перепланирование остатка', () => {
  const root = approved([['a1.ts'], ['b.ts'], ['c.ts'], ['d.ts']])
  passBlock(root, 'https://example.com/pr/1')
  ok(root, 'commit')
  const kept = state(root).blocks.slice(0, 2)
  ok(root, 'plan', input(root, [['d.ts', 'c.ts']]))
  const next = state(root)
  assert.deepEqual(next.blocks.slice(0, 2), kept)
  assert.deepEqual(next.blocks.slice(2).map((b: { status: string; branch: string }) => [b.status, b.branch]), [['planned', 'feat-3']])
  assert.deepEqual([...next.unassignedFiles].sort(), ['c.ts', 'd.ts'])
  assert.deepEqual([...next.blocks.slice(0, 2).flatMap(files), ...next.unassignedFiles].sort(), [...next.originalFiles].sort())
})

test('I18 состояние старого формата', () => {
  const root = repo()
  git(root, 'branch', 'feat_backup')
  git(root, 'switch', '-q', 'feat_backup')
  git(root, 'commit', '-q', '--allow-empty', '-m', 'backup')
  git(root, 'switch', '-q', 'feat')
  write(root, 'x.ts')
  git(root, 'add', 'x.ts')
  git(root, 'commit', '-q', '-m', 'm')
  write(root, STATE, JSON.stringify({
    sourceBranch: 'feat', baseBranch: 'main', createdAt: 'x', updatedAt: 'x', totalFiles: { logic: 1, assets: 0 }, originalFiles: ['x.ts'],
    blocks: [{ index: 1, branch: 'feat', baseBranch: 'main', files: { logic: ['x.ts'], assets: [] }, status: 'committed', commitMessage: 'm', commitSha: null, prUrl: null, prTitle: null }],
    unassignedFiles: [],
  }))
  assert.equal(ok(root, 'status').next, 'review')
  ok(root, 'reviewed')
  assert.equal(ok(root, 'status').next, 'pr')
})

test('I19 поиск разбиения по ветке', () => {
  const root = repo()
  dirty(root, 'x.ts', 'y.ts')
  ok(root, 'init', '--base', 'main')
  assert.equal(ok(root, 'status').next, 'plan')
  ok(root, 'plan', input(root, [['x.ts'], ['y.ts']]))
  ok(root, 'approve')
  passBlock(root, 'https://example.com/pr/1')
  assert.equal(ok(root, 'status').found, true)
  git(root, 'switch', '-q', 'feat')
  assert.equal(ok(root, 'status').found, true)
  git(root, 'switch', '-q', '-c', 'unrelated', 'main')
  assert.equal(ok(root, 'status').found, false)
  git(root, 'switch', '-q', '-f', 'feat_backup')
  const saved = read(root, STATE)
  assert.equal(ok(root, 'status').backup, true)
  assert.equal(git(root, 'branch', '--show-current'), 'feat_backup')
  assert.equal(read(root, STATE), saved)
})

test('I20 status отдаёт данные для PR второго блока', () => {
  const root = approved([['x.ts'], ['y.ts']])
  git(root, 'remote', 'add', 'origin', 'https://github.com/o/r.git')
  passBlock(root, 'https://example.com/pr/1')
  ok(root, 'commit')
  ok(root, 'reviewed')
  const real = processRunner(process.env)
  const runner: Runner = (command, args, options) => command === 'gh' ? { code: 0, stdout: 'gh', stderr: '' } : real(command, args, options)
  const { body } = cli(root, ['status'], { runner, env: { FORGEJO_TOKEN: 'secret-token' } })
  assert.deepEqual(body.pr, { route: 'github', base: 'feat', head: 'feat-2', title: 'Сообщение 2' })
  assert.equal(JSON.stringify(body).includes('secret-token'), false)
})
