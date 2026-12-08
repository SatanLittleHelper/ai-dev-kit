import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { run } from '../cli/run.mts'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

const write = (root: string, path: string, text = path): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

const commit = (root: string, path: string, text?: string): string => {
  write(root, path, text)
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', path)
  return git(root, 'rev-parse', 'HEAD')
}

const repo = (branch = 'main'): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'changes-')))
  git(root, 'init', '-q', '-b', branch)
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'test')
  git(root, 'config', 'commit.gpgsign', 'false')
  commit(root, 'README.md')
  return root
}

const scope = (cwd: string, ...args: string[]) => {
  const out: string[] = []
  const code = run(['scope', ...args], { cwd, out: text => out.push(text) })
  return { code, body: JSON.parse(out.join('\n')) }
}

test('берёт merge-base с локальной main и объединяет коммиты, правки и неотслеживаемые', () => {
  const root = repo()
  const base = git(root, 'rev-parse', 'HEAD')
  git(root, 'switch', '-qc', 'feature')
  commit(root, 'src/committed.ts')
  write(root, 'README.md', 'changed')
  write(root, 'new file.ts')

  const { code, body } = scope(root)

  assert.equal(code, 0)
  assert.equal(body.base, base)
  assert.equal(body.baseDetermined, true)
  assert.deepEqual(body.files, [
    { path: 'README.md', status: 'M' },
    { path: 'new file.ts', status: '?' },
    { path: 'src/committed.ts', status: 'A' },
  ])
  assert.equal(body.empty, false)
})

test('origin/HEAD важнее локальной main', () => {
  const root = repo()
  git(root, 'switch', '-qc', 'feature')
  const pushed = commit(root, 'pushed.ts')
  git(root, 'update-ref', 'refs/remotes/origin/trunk', pushed)
  git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
  commit(root, 'local.ts')

  const { body } = scope(root)

  assert.equal(body.base, pushed)
  assert.deepEqual(body.files, [{ path: 'local.ts', status: 'A' }])
})

test('--base задаёт ветку, от которой считать', () => {
  const root = repo()
  git(root, 'switch', '-qc', 'parent')
  const parent = commit(root, 'parent.ts')
  git(root, 'switch', '-qc', 'child')
  commit(root, 'child.ts')

  const { body } = scope(root, '--base', 'parent')

  assert.equal(body.base, parent)
  assert.deepEqual(body.files.map((file: { path: string }) => file.path), ['child.ts'])
})

test('неизвестная --base даёт код 2', () => {
  const { code, body } = scope(repo(), '--base', 'missing')

  assert.equal(code, 2)
  assert.equal(body.result, 'blocked')
  assert.match(body.reason, /missing/)
})

test('без основной ветки остаётся только незакоммиченное с пометкой', () => {
  const root = repo('work')

  const empty = scope(root).body
  assert.equal(empty.baseDetermined, false)
  assert.match(empty.reason, /коммиты задачи не проверены/)
  assert.equal(empty.emptySummary, 'Изменений в рабочем дереве нет; база не определена, коммиты задачи не проверены')

  write(root, 'dirty.ts')
  assert.deepEqual(scope(root).body.files, [{ path: 'dirty.ts', status: '?' }])
})

test('пустой состав при известной базе', () => {
  const { body } = scope(repo())

  assert.equal(body.empty, true)
  assert.equal(body.emptySummary, 'Изменений нет')
})

test('перечисляет конвенции, действующие на изменённые файлы', () => {
  const root = repo()
  commit(root, 'CLAUDE.md')
  commit(root, 'apps/api/AGENTS.md')
  commit(root, 'apps/web/AGENTS.md')
  git(root, 'switch', '-qc', 'feature')
  commit(root, 'apps/api/src/main.ts')

  assert.deepEqual(scope(root).body.conventions, ['CLAUDE.md', 'apps/api/AGENTS.md'])
})

test('из подпапки пути считаются от корня репозитория', () => {
  const root = repo()
  write(root, 'a/b.ts')

  assert.deepEqual(scope(join(root, 'a')).body.files, [{ path: 'a/b.ts', status: '?' }])
})
