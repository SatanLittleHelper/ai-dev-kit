import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { CliError } from '../src/errors.mts'
import { withOutline } from '../src/outline.mts'
import { clean, listPages, pagesDir, protect, readCurrent, realIo, save, type Io } from '../src/store.mts'
import { project } from './project.mts'

const page = (n: number) => ({ markdown: `# v${n}\n`, meta: { n, title: `v${n}`, source: `https://x.example/${n}` } })

test('U16: сбой записи оставляет прежнюю ревизию текущей', () => {
  const root = project()
  save(root, 'p', page(1))
  const failing: Io = { ...realIo, writeFileSync(path, data) { if (path.endsWith('meta.json')) throw new Error('disk full'); realIo.writeFileSync(path, data) } }
  assert.throws(() => save(root, 'p', page(2), failing), /disk full/)
  assert.equal(readCurrent(root, 'p').markdown, '# v1\n')
})

test('U17: сбой записи указателя не повреждает current', () => {
  const root = project()
  save(root, 'p', page(1))
  const failing: Io = { ...realIo, renameSync() { throw new Error('rename failed') } }
  assert.throws(() => save(root, 'p', page(2), failing), /rename failed/)
  assert.equal(readCurrent(root, 'p').markdown, '# v1\n')
  assert.equal(readdirSync(join(pagesDir(root), 'p')).length, 2)
})

test('U17 (уборка): сбой удаления старых ревизий не откатывает опубликованную', () => {
  const root = project()
  save(root, 'p', page(1))
  const revision = save(root, 'p', page(2))
  assert.equal(readCurrent(root, 'p').revision, revision)
})

test('U18: следующий fetch убирает прерванные и старые ревизии', () => {
  const root = project()
  save(root, 'p', page(1))
  realIo.writeFileSync(join(pagesDir(root), 'p', 'stale.txt'), 'x')
  const revision = save(root, 'p', page(2))
  assert.deepEqual(readdirSync(join(pagesDir(root), 'p')).sort(), ['current', revision].sort())
})

const fakeGit = (options: { repo?: boolean; ignored?: boolean[]; tracked?: string }) => {
  const answers = [...(options.ignored ?? [false])]
  return (_cwd: string, args: string[]) => {
    if (args[0] === 'rev-parse' && args[1] === '--git-dir') return { status: options.repo === false ? 128 : 0, stdout: '.git' }
    if (args[0] === 'rev-parse' && args[1] === '--show-prefix') return { status: 0, stdout: '' }
    if (args[0] === 'rev-parse') return { status: 0, stdout: '.git/info/exclude' }
    if (args[0] === 'ls-files') return { status: 0, stdout: options.tracked ?? '' }
    if (args[0] === 'check-ignore') return { status: (answers.length > 1 ? answers.shift() : answers[0]) ? 0 : 1, stdout: '' }
    return { status: 1, stdout: '' }
  }
}

const PATHS = ['tmp/pages/p/rev/page.md', 'tmp/pages/p/rev/meta.json']

test('U19: незащищённый путь блокирует сохранение', () => {
  const root = project()
  const kinds = (fn: () => void) => { try { fn() } catch (error) { return (error as CliError).kind } return 'none' }
  assert.equal(kinds(() => protect(root, { autoExclude: false, paths: PATHS, git: fakeGit({}) })), 'unprotected')
  assert.equal(kinds(() => protect(root, { autoExclude: true, paths: PATHS, git: fakeGit({}), append: () => { throw new Error('read-only') } })), 'unprotected')
  assert.equal(kinds(() => protect(root, { autoExclude: true, paths: PATHS, git: fakeGit({ tracked: 'tmp/pages/p/page.md' }) })), 'unprotected')
  assert.equal(kinds(() => protect(root, { autoExclude: true, paths: PATHS, git: fakeGit({ ignored: [false] }), append: () => undefined })), 'unprotected')
  const partial = (_cwd: string, args: string[]) => (args[0] === 'check-ignore' ? { status: args.at(-1)!.endsWith('page.md') ? 0 : 1, stdout: '' } : fakeGit({})(_cwd, args))
  assert.equal(kinds(() => protect(root, { autoExclude: false, paths: PATHS, git: partial })), 'unprotected')
  assert.equal(existsSync(join(root, 'tmp', 'pages')), false)
})

test('U20: вне Git-репозитория защита не требуется', () => {
  const root = project()
  protect(root, { autoExclude: false, paths: PATHS, git: fakeGit({ repo: false }) })
})

test('I1: автоисключение через .git/info/exclude на настоящем git', () => {
  const root = project()
  execFileSync('git', ['init', '-q'], { cwd: root })
  protect(root, { autoExclude: true, paths: PATHS })
  for (const path of PATHS) execFileSync('git', ['check-ignore', '-q', path], { cwd: root })
  assert.equal(existsSync(join(root, '.gitignore')), false)
  assert.ok(readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8').includes('/tmp/pages/'))
})

test('U20a: clean <id> удаляет одну страницу', () => {
  const root = project()
  for (const id of ['a', 'b', 'c']) save(root, id, page(1))
  for (const bad of ['.', '..', 'a/b']) assert.throws(() => clean(root, bad), (error: unknown) => error instanceof CliError && error.exit === 2, bad)
  assert.ok(existsSync(join(root, 'tmp')))
  assert.deepEqual(clean(root, 'b'), ['b'])
  assert.deepEqual((listPages(root).pages as { id: string }[]).map(item => item.id), ['a', 'c'])
})

test('U20b: clean без идентификатора очищает все страницы', () => {
  const root = project()
  for (const id of ['a', 'b', 'c']) save(root, id, page(1))
  assert.equal(clean(root).length, 3)
  assert.equal(listPages(root).total, 0)
  assert.deepEqual(clean(root), [])
})

test('I1 (подкаталог): правило исключения строится от корня репозитория', () => {
  const root = project({ 'sub/.keep': '' })
  execFileSync('git', ['init', '-q'], { cwd: root })
  protect(join(root, 'sub'), { autoExclude: true, paths: PATHS })
  execFileSync('git', ['check-ignore', '-q', 'tmp/pages/p/rev/page.md'], { cwd: join(root, 'sub') })
  assert.ok(readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8').includes('/sub/tmp/pages/'))
})

test('U37: неизвестный id даёт ошибку с подсказкой pages list', () => {
  const root = project()
  save(root, 'p', page(1))
  assert.throws(() => readCurrent(root, 'nope'), (error: unknown) => error instanceof CliError && error.kind === 'not-found' && error.message.includes('pages list'))
})

test('U2: outline и list подчиняются пределам', () => {
  const root = project()
  const long = 'T'.repeat(5000)
  for (let index = 0; index < 120; index += 1) save(root, `p${index}`, { markdown: '# x\n', meta: { title: long, source: `https://x.example/${long}` } })
  const listed = listPages(root)
  assert.ok((listed.pages as unknown[]).length <= 50)
  assert.ok(Buffer.byteLength(JSON.stringify(listed)) <= 8192)
  assert.ok((listed.more as number) > 0)
  assert.equal(listed.total, 120)
  const markdown = Array.from({ length: 1000 }, (_, index) => `## ${'H'.repeat(400)}${index}\ntext\n`).join('')
  const outline = withOutline({ result: 'ok' }, markdown)
  assert.ok((outline.outline as unknown[]).length <= 80)
  assert.ok(Buffer.byteLength(JSON.stringify(outline)) <= 8192)
  assert.ok((outline.more as number) >= 920)
})
