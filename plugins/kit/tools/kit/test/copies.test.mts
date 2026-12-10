import assert from 'node:assert/strict'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { REPO_ROOT, write } from './fixtures.mts'

const TOOL = 'plugins/kit/tools/forgejo'
const COPY = 'plugins/pr-flow-codex/forgejo'

function sandbox(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'kit-forgejo-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const file of ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json', 'opencode.jsonc', 'rules/RULES.md', 'setup.sh', 'registry/components.json']) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    cpSync(join(REPO_ROOT, file), join(root, file))
  }
  write(root, `${TOOL}/src/a.mts`, 'a')
  write(root, `${TOOL}/cli/main.mts`, 'm')
  write(root, `${TOOL}/test/a.test.mts`, 'test')
  write(root, 'plugins/kit/tools/shared/merge-config.mts', 'shared')
  return root
}

const check = (root: string) => dispatch(['generate', '--check'], root)

test('U9 generate создаёт копию только из src и cli', t => {
  const root = sandbox(t)
  assert.equal(dispatch(['generate'], root).code, 0)
  assert.ok(existsSync(join(root, COPY)), 'generate создаёт каталог копии')
  assert.deepEqual(readdirSync(join(root, COPY)).sort(), ['cli', 'src'])
  assert.equal(readFileSync(join(root, COPY, 'src/a.mts'), 'utf8'), 'a')
  assert.equal(readFileSync(join(root, COPY, 'cli/main.mts'), 'utf8'), 'm')
})

test('U10 check видит правку копии и не меняет диск', t => {
  const root = sandbox(t)
  write(root, `${COPY}/src/a.mts`, 'a')
  write(root, `${COPY}/cli/main.mts`, 'm')
  appendFileSync(join(root, COPY, 'src/a.mts'), 'edited')
  const result = check(root)
  assert.equal(result.code, 1)
  assert.match(result.stdout, /forgejo\/src\/a\.mts/)
  assert.equal(readFileSync(join(root, COPY, 'src/a.mts'), 'utf8'), 'aedited')
})

test('U11 check видит отсутствующий в копии файл', t => {
  const root = sandbox(t)
  write(root, `${COPY}/src/a.mts`, 'a')
  write(root, `${COPY}/cli/main.mts`, 'm')
  writeFileSync(join(root, TOOL, 'src/new.mts'), 'n')
  const result = check(root)
  assert.equal(result.code, 1)
  assert.match(result.stdout, /forgejo\/src\/new\.mts/)
})

test('U12 лишний файл виден проверке и удаляется генерацией', t => {
  const root = sandbox(t)
  write(root, `${COPY}/src/a.mts`, 'a')
  write(root, `${COPY}/cli/main.mts`, 'm')
  writeFileSync(join(root, COPY, 'extra.txt'), 'x')
  const result = check(root)
  assert.equal(result.code, 1)
  assert.match(result.stdout, /extra\.txt/)
  assert.equal(dispatch(['generate'], root).code, 0)
  assert.equal(existsSync(join(root, COPY, 'extra.txt')), false)
})

test('U17 пропавший источник виден проверке, копия не удаляется', t => {
  const root = sandbox(t)
  assert.equal(dispatch(['generate'], root).code, 0)
  rmSync(join(root, TOOL), { recursive: true })
  assert.notEqual(check(root).code, 0)
  assert.notEqual(dispatch(['generate'], root).code, 0)
  assert.ok(existsSync(join(root, COPY, 'src/a.mts')))
})

test('U13 копия в репозитории совпадает с источником', () => {
  const result = check(REPO_ROOT)
  assert.equal(result.code, 0, result.stdout)
})

const CORE = 'plugins/kit/tools/pr-flow/src'
const COPIES = ['mods/pr-flow/hooks/shared/a.ts', 'plugins/pr-flow-codex/hooks/shared/a.ts', 'mods/pr-flow/forgejo/src/a.mts', `${COPY}/src/a.mts`, 'mods/pr-flow/shared/merge-config.mts', `${COPY.replace('/forgejo', '')}/shared/merge-config.mts`]

test('I1 check видит правку, пропажу и лишний файл каждой копии', t => {
  const root = sandbox(t)
  write(root, `${CORE}/a.ts`, 'core')
  assert.equal(dispatch(['generate'], root).code, 0)
  for (const path of COPIES) {
    assert.ok(existsSync(join(root, path)), `Не сгенерирована копия ${path}`)
    const original = readFileSync(join(root, path), 'utf8')
    const extra = `${path}.extra`
    for (const [broken, damage] of [
      [path, () => appendFileSync(join(root, path), 'edited')],
      [path, () => rmSync(join(root, path))],
      [extra, () => writeFileSync(join(root, extra), 'x')],
    ] as const) {
      damage()
      const result = check(root)
      assert.equal(result.code, 1, broken)
      assert.ok(result.stdout.includes(broken), result.stdout)
      rmSync(join(root, extra), { force: true })
      writeFileSync(join(root, path), original)
    }
  }
})

test('I2 пустой источник ядра не удаляет и не меняет копии', t => {
  const root = sandbox(t)
  write(root, `${CORE}/a.ts`, 'core')
  assert.equal(dispatch(['generate'], root).code, 0)
  rmSync(join(root, CORE, 'a.ts'))
  assert.notEqual(check(root).code, 0)
  assert.notEqual(dispatch(['generate'], root).code, 0)
  for (const path of COPIES.slice(0, 2)) assert.equal(readFileSync(join(root, path), 'utf8'), 'core', path)
})
