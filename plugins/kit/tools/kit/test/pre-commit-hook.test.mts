import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pluginCopies } from '../src/copies.mts'
import { REPO_ROOT } from './fixtures.mts'

const HOOK = '.githooks/pre-commit'
const hookText = () => readFileSync(join(REPO_ROOT, HOOK), 'utf8')

test('PC1 каталоги копий в pre-commit покрывают все копии, которые строит generate', () => {
  const listed = [...hookText().matchAll(/^  ((?:mods|plugins)\/\S+)$/gm)].map(m => m[1])
  const { files } = pluginCopies(REPO_ROOT)
  const uncovered = [...files.keys()].filter(path => !listed.some(root => path === root || path.startsWith(`${root}/`)))
  assert.deepEqual(uncovered, [])
  for (const root of listed) assert.ok([...files.keys()].some(path => path === root || path.startsWith(`${root}/`)), `${root}: нет такой копии`)
})

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })

function repo(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'kit-precommit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text) }
  // generate в песочнице — это фейковый CLI: хук должен вызвать именно его и затем добавить копии.
  put('plugins/kit/tools/kit/cli/main.mts', "import { mkdirSync, writeFileSync } from 'node:fs'\nmkdirSync('mods/pr-flow/shared', { recursive: true })\nwriteFileSync('mods/pr-flow/shared/x.mts', 'copy')\n")
  put('plugins/kit/tools/shared/x.mts', 'source')
  put('README.md', 'x')
  mkdirSync(join(root, '.githooks'), { recursive: true })
  cpSync(join(REPO_ROOT, HOOK), join(root, HOOK))
  chmodSync(join(root, HOOK), 0o755)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.email', 't@example.invalid'); git(root, 'config', 'user.name', 't')
  git(root, 'config', 'core.hooksPath', '.githooks')
  git(root, 'add', '-A'); git(root, 'commit', '-q', '--no-verify', '-m', 'init')
  return root
}

test('PC2 изменение источника добавляет копии в тот же коммит', t => {
  const root = repo(t)
  writeFileSync(join(root, 'plugins/kit/tools/shared/x.mts'), 'changed')
  git(root, 'add', '-A')
  const commit = spawnSync('git', ['commit', '-q', '-m', 'change'], { cwd: root, encoding: 'utf8' })
  assert.equal(commit.status, 0, commit.stderr)
  assert.match(git(root, 'show', '--name-only', '--format=', 'HEAD'), /mods\/pr-flow\/shared\/x\.mts/)
  assert.equal(git(root, 'status', '--porcelain'), '')
})

test('PC3 коммит без изменений источников generate не запускает', t => {
  const root = repo(t)
  writeFileSync(join(root, 'README.md'), 'y')
  git(root, 'add', '-A')
  const commit = spawnSync('git', ['commit', '-q', '-m', 'docs'], { cwd: root, encoding: 'utf8' })
  assert.equal(commit.status, 0, commit.stderr)
  assert.doesNotMatch(git(root, 'show', '--name-only', '--format=', 'HEAD'), /mods\//)
})
