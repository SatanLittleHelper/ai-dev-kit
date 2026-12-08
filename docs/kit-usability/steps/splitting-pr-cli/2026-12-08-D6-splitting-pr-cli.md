<!-- plan-review:implementation -->

## Не сошлись

Замечания двух итераций автоматического ревью, отклонённые сознательно:

- Транзакционность «git + JSON», блокировки и восстановление после прерывания между шагами: локальный однопользовательский инструмент, исходный diff лежит в backup-ветке.
- Хеш файла плана для `approve`: расхождение возможно только при сбое записи состояния сразу после записи плана.
- Переименование с переписанным содержимым остаётся парой «удалён + новый»: оба пути видны в плане. Незакоммиченные правки внутри submodule суперпроект не может закоммитить в любом случае.
- Forgejo определяется так же, как в инструменте `forgejo` кита: неизвестный хост при заданном `FORGEJO_TOKEN` считается Forgejo.
- Сверяется только тема коммита: hooks могут законно добавлять trailers.
- Пустая ветка блока из прежнего плана переиспользуется, иначе нельзя перепланировать после `record-pr`.

<!-- plan-review-disagreement:end -->

# D6: CLI `split-pr` — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** перенести механику скилла `splitting-pr` в инструмент `plugins/kit/tools/split-pr/`.

**Architecture:** чистая логика (классификация, проверка разбиения, маршрут PR) отделена от команд, работающих с git и файлом состояния. Git вызывается через подменяемый `Runner`. Инвариант сохранности файлов проверяется при каждой записи состояния.

**Tech Stack:** Node 24 (`.mts`), `node:test`, `node:util` `parseArgs`, git.

**Дополнительные предохранители** (по итогам ревью плана): `init` отказывает на основной ветке, при незавершённой операции Git и когда `--unstage` потерял бы версию из индекса; `reviewed` сверяет коммит блока с планом (файлы, сообщение, один коммит поверх предыдущего блока); `record-pr` требует ветку без новых коммитов после ревью; площадка PR определяется функциями `forgejo/src/remote.mts`.

**Уточнение спеки.** Список файлов строится не из `git status --porcelain`, а из `git diff --name-status -z -M HEAD <дерево backup>`. При пустом индексе `git status` показывает переименование как удаление и неотслеживаемый файл, поэтому требование «переименование — одна единица» через него не выполнить. Кейс U2 проверяет разбор вывода `git diff --name-status -z`.

## Global Constraints

- `rules/base/minimal-change.md`.
- Node 24 без зависимостей.
- Коды выхода: `0` успех, `1` часть работы не выполнена, `2` неверный вызов или не выполнено предусловие. `needs-input` — код `2`.
- CLI не делает push, не создаёт PR, не использует `--no-verify`, не удаляет и не перезаписывает backup-ветку.
- Пути во входных файлах и флагах — от корня репозитория.

## Файлы

| Файл | Ответственность |
|---|---|
| `plugins/kit/tools/split-pr/src/files.mts` | классификация и разбор `--name-status -z` |
| `plugins/kit/tools/split-pr/src/blocks.mts` | проверка разбиения, имена веток, маршрут PR, markdown плана |
| `plugins/kit/tools/split-pr/src/core.mts` | типы, ошибки, git, состояние и его инвариант |
| `plugins/kit/tools/split-pr/src/commands.mts` | команды |
| `plugins/kit/tools/split-pr/cli/run.mts`, `cli/main.mts` | аргументы и вывод |
| `plugins/kit/tools/split-pr/test/unit.test.mts`, `test/cli.test.mts` | тесты |
| `plugins/kit/skills/splitting-pr/SKILL.md` | тонкое тело скилла; `references/` удаляется |
| `plugins/kit/tools/CONVENTIONS.md`, `CLAUDE.md` | уточнение про коммит, список инструментов |

### Task 1: Чистая логика разбиения

**Test IDs:** U1, U2, U3, U4, U5, U6, U7, U8

**Files:**
- Create: `plugins/kit/tools/split-pr/src/files.mts`, `plugins/kit/tools/split-pr/src/blocks.mts`
- Test: `plugins/kit/tools/split-pr/test/unit.test.mts` (слой unit)

**Interfaces:**
- Produces: `isAsset(path)`, `splitKinds(paths): Files`, `parseNameStatus(raw): Entry[]`, `checkPlan(input, files): string[]`, `layout(source, base, from, count)`, `prRoute(url, hasToken, hasGh)`, `renderPlan(blocks, input)`.

<!-- plan-review:end -->

<!-- plan-review:tests -->

- [ ] **Step 1: Написать падающие тесты**

<!-- file: plugins/kit/tools/split-pr/test/unit.test.mts -->
```ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPlan, layout, prRoute } from '../src/blocks.mts'
import { parseNameStatus, splitKinds } from '../src/files.mts'

const block = (files: string[], over: Record<string, unknown> = {}) => ({ commitMessage: 'm', reason: 'r', files, ...over })
const many = (count: number, ext = 'ts') => Array.from({ length: count }, (_, i) => `f${i}.${ext}`)

test('U1 классификация по расширению и пути', () => {
  const assets = ['README.md', 'docs/x.mdx', 'logo.svg', 'ru.po', 'README', 'pkg/CHANGELOG']
  assert.deepEqual(splitKinds(['src/a.ts', 'package.json', ...assets]), { logic: ['src/a.ts', 'package.json'], assets })
})

test('U2 разбор --name-status -z', () => {
  const raw = ['M', 'a b.ts', 'D', 'gone.ts', 'R087', 'old.ts', 'new.ts', 'A', 'x.ts', ''].join('\0')
  assert.deepEqual(parseNameStatus(raw), [{ path: 'a b.ts' }, { path: 'gone.ts' }, { path: 'new.ts', from: 'old.ts' }, { path: 'x.ts' }])
})

test('U3 пропущенный файл отклоняется', () => {
  assert.match(checkPlan([block(['a', 'b'])], ['a', 'b', 'c']).join(), /c/)
})

test('U4 дубликат и неизвестный файл отклоняются', () => {
  assert.match(checkPlan([block(['a']), block(['a', 'b'])], ['a', 'b']).join(), /a/)
  assert.match(checkPlan([block(['a', 'zzz'])], ['a']).join(), /zzz/)
})

test('U5 лимит 15 logic-файлов', () => {
  const ok = (files: string[], over = {}) => checkPlan([block(files, over)], files).length === 0
  assert.equal(ok(many(15)), true)
  assert.equal(ok(many(16)), false)
  assert.equal(ok(many(16), { capExceededReason: 'связаны' }), true)
  assert.equal(ok([...many(15), ...many(5, 'md')]), true)
})

test('U6 пустое сообщение коммита отклоняется', () => {
  assert.match(checkPlan([block(['a'], { commitMessage: '  ' })], ['a']).join(), /Блок 1/)
})

test('U7 имена веток и base по порядку', () => {
  assert.deepEqual(layout('feat', 'main', 0, 3), [
    { index: 1, branch: 'feat', baseBranch: 'main' },
    { index: 2, branch: 'feat-2', baseBranch: 'feat' },
    { index: 3, branch: 'feat-3', baseBranch: 'feat-2' },
  ])
})

test('U8 маршрут создания PR', () => {
  assert.equal(prRoute('git@github.com:o/r.git', true, true), 'github')
  assert.equal(prRoute('https://forge.example/o/r.git', true, false), 'forgejo')
  assert.equal(prRoute('https://forge.example/o/r.git', false, true), 'manual')
  assert.equal(prRoute('ssh://git@ssh.github.com:443/o/r.git', true, true), 'github')
  assert.equal(prRoute('https://gitlab.com/o/r.git', true, true), 'manual')
  assert.equal(prRoute('', true, true), 'manual')
})
```

- [ ] **Step 2: Прогон**

Run: `node --test plugins/kit/tools/split-pr/test/unit.test.mts`
Expected: FAIL — модулей `../src/blocks.mts` и `../src/files.mts` ещё нет.

<!-- plan-review:end -->

<!-- plan-review:implementation -->

- [ ] **Step 3: Минимальная реализация**

<!-- file: plugins/kit/tools/split-pr/src/files.mts -->
```ts
export interface Files { logic: string[]; assets: string[] }
export interface Entry { path: string; from?: string }

const ASSET = /\.(md|mdx|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|eot|pdf|po|pot)$/i
const ASSET_NAME = /(^|\/)(README|CHANGELOG)[^/]*$/i

export const isAsset = (path: string): boolean => ASSET.test(path) || ASSET_NAME.test(path)

export const splitKinds = (paths: string[]): Files => ({
  logic: paths.filter(path => !isAsset(path)),
  assets: paths.filter(isAsset),
})

export function parseNameStatus(raw: string): Entry[] {
  const fields = raw.split('\0')
  const entries: Entry[] = []
  for (let i = 0; i < fields.length - 1; i += 1) {
    const status = fields[i]
    if (status.startsWith('R')) {
      entries.push({ from: fields[i + 1], path: fields[i + 2] })
      i += 2
    } else {
      entries.push({ path: fields[i + 1] })
      i += 1
    }
  }
  return entries
}
```

<!-- file: plugins/kit/tools/split-pr/src/blocks.mts -->
```ts
import { detect, parseRemote } from '../../forgejo/src/remote.mts'
import { splitKinds } from './files.mts'

export const CAP = 15

export interface PlanBlock {
  commitMessage: string
  reason: string
  files: string[]
  notes?: Record<string, string>
  capExceededReason?: string | null
}

export function checkPlan(input: unknown, files: string[]): string[] {
  if (!Array.isArray(input) || !input.length) return ['Ожидается непустой массив блоков.']
  const problems: string[] = []
  const owner = new Map<string, number>()
  const known = new Set(files)
  input.forEach((block: Partial<PlanBlock>, i) => {
    const name = `Блок ${i + 1}`
    if (typeof block?.commitMessage !== 'string' || !block.commitMessage.trim()) problems.push(`${name}: пустое сообщение коммита.`)
    else if (/[\r\n]/.test(block.commitMessage)) problems.push(`${name}: сообщение коммита должно быть одной строкой.`)
    const text = (value: unknown): boolean => value === undefined || value === null || typeof value === 'string'
    if (!text(block?.reason) || !text(block?.capExceededReason) || !Object.values(block?.notes ?? {}).every(text)) {
      problems.push(`${name}: reason, capExceededReason и notes должны быть строками.`)
      return
    }
    if (!Array.isArray(block?.files) || !block.files.length || !block.files.every(path => typeof path === 'string')) {
      problems.push(`${name}: нет файлов.`)
      return
    }
    for (const path of block.files) {
      if (!known.has(path)) problems.push(`${name}: файла нет в diff: ${path}`)
      else if (owner.has(path)) problems.push(`${name}: файл уже в блоке ${owner.get(path)}: ${path}`)
      owner.set(path, i + 1)
    }
    const logic = splitKinds(block.files).logic.length
    if (logic > CAP && !block.capExceededReason?.trim()) {
      problems.push(`${name}: ${logic} logic-файлов при лимите ${CAP}; укажите capExceededReason.`)
    }
  })
  const missing = files.filter(path => !owner.has(path))
  if (missing.length) problems.push(`Файлы не попали ни в один блок: ${missing.join(', ')}`)
  return problems
}

// from — сколько блоков с коммитом уже есть перед новыми.
export function layout(source: string, base: string, from: number, count: number) {
  const branch = (index: number): string => (index === 1 ? source : `${source}-${index}`)
  return Array.from({ length: count }, (_, i) => {
    const index = from + i + 1
    return { index, branch: branch(index), baseBranch: index === 1 ? base : branch(index - 1) }
  })
}

export function prRoute(url: string, hasToken: boolean, hasGh: boolean): 'github' | 'forgejo' | 'manual' {
  const host = parseRemote(url)?.host.split(':')[0].toLowerCase()
  if (host === 'github.com' || host === 'ssh.github.com') return hasGh ? 'github' : 'manual'
  return hasToken && detect(url) ? 'forgejo' : 'manual'
}

const cell = (text: string): string => text.replaceAll('|', '\\|').replaceAll('\n', ' ')

export function renderPlan(blocks: { index: number; branch: string; baseBranch: string }[], input: PlanBlock[], renames: Record<string, string> = {}): string {
  const lines = ['# План разбиения', '', '| # | Ветка | База | Сообщение коммита | Logic | Assets |', '|---|---|---|---|---|---|']
  blocks.forEach(({ index, branch, baseBranch }, i) => {
    const kinds = splitKinds(input[i].files)
    lines.push(`| ${index} | ${cell(branch)} | ${cell(baseBranch)} | ${cell(input[i].commitMessage)} | ${kinds.logic.length} | ${kinds.assets.length} |`)
  })
  blocks.forEach(({ index }, i) => {
    const { commitMessage, reason, files, notes, capExceededReason } = input[i]
    const kinds = splitKinds(files)
    lines.push('', `## Блок ${index}`, '', reason ?? '', '', `Commit: \`${commitMessage}\``)
    if (kinds.logic.length > CAP) lines.push('', `**Лимит превышен:** ${capExceededReason}`)
    lines.push('', '| # | Файл | Вид | Примечание |', '|---|---|---|---|')
    const rows = [...kinds.logic.map(path => [path, 'logic']), ...kinds.assets.map(path => [path, 'asset'])]
    rows.forEach(([path, kind], row) => lines.push(`| ${row + 1} | ${cell(path)} | ${kind} | ${cell([Object.hasOwn(renames, path) && `переименован из ${renames[path]}`, notes && Object.hasOwn(notes, path) && notes[path]].filter(Boolean).join('; '))} |`))
  })
  return `${lines.join('\n')}\n`
}
```

<!-- plan-review:end -->

<!-- plan-review:tests -->

- [ ] **Step 4: Прогон**

Run: `node --test plugins/kit/tools/split-pr/test/unit.test.mts`
Expected: PASS, 8 тестов.

<!-- plan-review:end -->

<!-- plan-review:implementation -->

### Task 2: Команды и CLI

**Test IDs:** I1, I2, I3, I4, I5, I6, I7, I8, I9, I10, I11, I12, I13, I14, I15, I16, I17, I18, I19, I20

**Files:**
- Create: `plugins/kit/tools/split-pr/src/core.mts`, `src/commands.mts`, `cli/run.mts`, `cli/main.mts`
- Test: `plugins/kit/tools/split-pr/test/cli.test.mts` (слой integration, настоящий git во временном каталоге)

**Interfaces:**
- Consumes: всё из Task 1.
- Produces: `run(argv, { cwd, out, env?, runner? }): number`.

<!-- plan-review:end -->

<!-- plan-review:tests -->

- [ ] **Step 1: Написать падающие тесты**

<!-- file: plugins/kit/tools/split-pr/test/cli.test.mts -->
```ts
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
```

- [ ] **Step 2: Прогон**

Run: `node --test plugins/kit/tools/split-pr/test/cli.test.mts`
Expected: FAIL — модулей `../cli/run.mts` и `../src/core.mts` ещё нет.

<!-- plan-review:end -->

<!-- plan-review:implementation -->

- [ ] **Step 3: Минимальная реализация**

<!-- file: plugins/kit/tools/split-pr/src/core.mts -->
```ts
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Files } from './files.mts'

export interface RunResult { code: number; stdout: string; stderr: string }
export type Runner = (command: string, args: string[], options: { cwd: string; env?: Record<string, string> }) => RunResult

export const processRunner = (env: NodeJS.ProcessEnv): Runner => (command, args, options) => {
  const result = spawnSync(command, args, { cwd: options.cwd, env: { ...env, ...options.env }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr || result.error?.message || '' }
}

export type Status = 'planned' | 'approved' | 'committed' | 'review-passed' | 'pr-created'

export interface Block {
  index: number
  branch: string
  baseBranch: string
  files: Files
  status: Status
  commitMessage: string
  commitSha: string | null
  prUrl: string | null
  prTitle: string | null
}

export interface State {
  sourceBranch: string
  baseBranch: string
  createdAt: string
  updatedAt: string
  totalFiles: { logic: number; assets: number }
  originalFiles: string[]
  renames?: Record<string, string>
  blocks: Block[]
  unassignedFiles: string[]
}

export class Fail extends Error {}

export interface Context { root: string; run: Runner; env: NodeJS.ProcessEnv }

export function git(ctx: Context, args: string[], env?: Record<string, string>): string {
  const result = ctx.run('git', ['--literal-pathspecs', ...args], { cwd: ctx.root, env })
  if (result.code !== 0) throw new Fail(`git ${args[0]}: ${result.stderr.trim() || result.stdout.trim() || `код ${result.code}`}`)
  return result.stdout
}

export const currentBranch = (ctx: Context): string => {
  const result = ctx.run('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: ctx.root })
  if (result.code !== 0) throw new Fail('HEAD не указывает на ветку.')
  return result.stdout.trim()
}

export const branchSha = (ctx: Context, branch: string): string | null => {
  const result = ctx.run('git', ['rev-parse', '-q', '--verify', `refs/heads/${branch}`], { cwd: ctx.root })
  return result.code === 0 ? result.stdout.trim() : null
}

export const STORE = '.claude/pr-split'
const slug = (branch: string): string => branch.replaceAll('/', '-')
export const statePath = (ctx: Context, source: string): string => join(ctx.root, STORE, `${slug(source)}-state.json`)
export const planPath = (ctx: Context, source: string): string => join(ctx.root, STORE, `${slug(source)}-plan.md`)

export const blockFiles = (block: Block): string[] => [...block.files.logic, ...block.files.assets]

const sha = (ctx: Context, ref: string): string | null => {
  const result = ctx.run('git', ['rev-parse', '-q', '--verify', `${ref}^{commit}`], { cwd: ctx.root })
  return result.code === 0 ? result.stdout.trim() : null
}

// Коммит, на котором должен стоять блок: коммит предыдущего блока или родитель backup.
export const expectedParent = (ctx: Context, state: State, block: Block): string => {
  const previous = state.blocks[state.blocks.indexOf(block) - 1]
  const parent = previous ? previous.commitSha : sha(ctx, `refs/heads/${state.sourceBranch}_backup^`)
  if (!parent) throw new Fail(`Не определить, на каком коммите должен стоять блок ${block.index}: нет backup-ветки или SHA предыдущего блока.`)
  return parent
}

export const renamedFrom = (renames: Record<string, string> | undefined, path: string): string | undefined =>
  renames && Object.hasOwn(renames, path) ? renames[path] : undefined

export function requireNoOperation(ctx: Context): void {
  for (const ref of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    if (ctx.run('git', ['rev-parse', '-q', '--verify', ref], { cwd: ctx.root }).code === 0) throw new Fail(`Не завершена операция Git (${ref}).`)
  }
}

export const withSources = (state: State, paths: string[]): string[] =>
  paths.flatMap(path => {
    const from = renamedFrom(state.renames, path)
    return from ? [path, from] : [path]
  })

// Чем HEAD отличается от согласованного блока; null — коммит соответствует плану.
export function mismatch(ctx: Context, state: State, block: Block): { message: string; extra: string[]; missing: string[] } | null {
  const parent = expectedParent(ctx, state, block)
  const expected = new Set(withSources(state, blockFiles(block)))
  const actual = new Set(git(ctx, ['diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', 'HEAD']).split('\0').filter(Boolean))
  const extra = [...actual].filter(path => !expected.has(path))
  const missing = [...expected].filter(path => !actual.has(path))
  const problems = [
    sha(ctx, 'HEAD^') !== parent && 'поверх предыдущего блока должен быть ровно один коммит',
    git(ctx, ['log', '-1', '--format=%s']).trim() !== block.commitMessage.trim() && 'сообщение коммита отличается от согласованного',
    extra.length && `лишние файлы: ${extra.join(', ')}`,
    missing.length && `нет файлов: ${missing.join(', ')}`,
  ].filter(Boolean)
  return problems.length ? { message: `Коммит блока ${block.index} расходится с планом: ${problems.join('; ')}.`, extra, missing } : null
}

export function checkInvariant(state: State): void {
  const counted = [...state.blocks.filter(block => block.status !== 'planned').flatMap(blockFiles), ...state.unassignedFiles].sort()
  const original = [...state.originalFiles].sort()
  if (counted.length !== original.length || counted.some((path, i) => path !== original[i])) {
    const lost = original.filter(path => !counted.includes(path))
    const extra = counted.filter((path, i) => !original.includes(path) || counted[i - 1] === path)
    throw new Fail(`Нарушена сохранность файлов. Потеряны: ${lost.join(', ') || '—'}. Лишние или повторные: ${extra.join(', ') || '—'}.`)
  }
}

export function save(ctx: Context, state: State): void {
  checkInvariant(state)
  state.updatedAt = new Date().toISOString()
  const path = statePath(ctx, state.sourceBranch)
  mkdirSync(join(ctx.root, STORE), { recursive: true })
  writeFileSync(`${path}.tmp`, `${JSON.stringify(state, null, 2)}\n`)
  renameSync(`${path}.tmp`, path)
}

export function findState(ctx: Context, branch: string): { state?: State; backup: boolean } {
  const dir = join(ctx.root, STORE)
  if (!existsSync(dir)) return { backup: false }
  const states: State[] = readdirSync(dir).filter(name => name.endsWith('-state.json'))
    .map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')))
  const backup = states.find(state => branch === `${state.sourceBranch}_backup`)
  if (backup) return { state: backup, backup: true }
  return { state: states.find(state => state.sourceBranch === branch || state.blocks.some(block => block.branch === branch)), backup: false }
}
```

<!-- file: plugins/kit/tools/split-pr/src/commands.mts -->
```ts
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkPlan, layout, prRoute, renderPlan } from './blocks.mts'
import type { PlanBlock } from './blocks.mts'
import { blockFiles, branchSha, currentBranch, expectedParent, Fail, findState, git, mismatch, planPath, requireNoOperation, save, statePath, STORE, withSources } from './core.mts'
import type { Block, Context, State } from './core.mts'
import { parseNameStatus, splitKinds } from './files.mts'

export interface Response { result: 'ok' | 'partial' | 'needs-input'; message: string; [key: string]: unknown }

const ok = (message: string, data: Record<string, unknown> = {}): Response => ({ result: 'ok', message, ...data })
const list = (raw: string): string[] => raw.split('\0').filter(Boolean)
const stagedFiles = (ctx: Context): string[] => list(git(ctx, ['diff', '--cached', '--name-only', '-z']))

function requireState(ctx: Context): State {
  const { state, backup } = findState(ctx, currentBranch(ctx))
  if (backup) throw new Fail('Это backup-ветка разбиения; переключитесь на рабочую ветку.')
  if (!state) throw new Fail('Для текущей ветки разбиения нет: сначала init.')
  return state
}

function currentBlock(state: State): Block {
  const block = state.blocks.find(item => item.status !== 'pr-created')
  if (!block) throw new Fail('Незавершённых блоков нет: сначала plan.')
  return block
}

function requireBranch(ctx: Context, block: Block): void {
  const branch = currentBranch(ctx)
  if (branch !== block.branch) throw new Fail(`Блок ${block.index} живёт в ветке ${block.branch}, а текущая — ${branch}.`)
}

export function init(ctx: Context, base: string, unstage: boolean): Response {
  const source = currentBranch(ctx)
  const backup = `${source}_backup`
  const trunk = ctx.run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: ctx.root }).stdout.trim().replace(/^origin\//, '')
  if ([base, trunk, 'main', 'master', 'trunk'].includes(source)) throw new Fail(`Ветка ${source} основная или совпадает с base: перенесите изменения в рабочую ветку.`)
  if (findState(ctx, source).state || existsSync(statePath(ctx, source))) throw new Fail('Состояние разбиения для этой ветки уже есть: используйте status.')
  requireNoOperation(ctx)
  if (branchSha(ctx, backup)) throw new Fail(`Ветка ${backup} уже существует; переименуйте или удалите её вручную.`)
  if (list(git(ctx, ['diff', '--name-only', '--diff-filter=U', '-z'])).length) throw new Fail('Есть неразрешённые конфликты.')
  const staged = stagedFiles(ctx)
  if (staged.length) {
    if (!unstage) {
      return { result: 'needs-input', message: 'В индексе есть изменения.', question: 'Снять изменения с индекса перед разбиением? Содержимое файлов не меняется.', options: ['Снять (init --unstage)', 'Остановиться'] }
    }
    const indexOnly = list(git(ctx, ['diff', '--name-only', '--no-renames', '-z'])).filter(path => staged.includes(path))
    if (indexOnly.length) throw new Fail(`Версия в индексе отличается от рабочей копии и пропала бы: ${indexOnly.join(', ')}. Сохраните нужную версию и снимите файлы с индекса.`)
  }

  const dir = mkdtempSync(join(tmpdir(), 'split-pr-index-'))
  const env = { GIT_INDEX_FILE: join(dir, 'index') }
  try {
    // Копия настоящего индекса сохраняет файлы, добавленные через git add -f.
    const index = resolve(ctx.root, git(ctx, ['rev-parse', '--git-path', 'index']).trim())
    if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE)
    git(ctx, ['add', '-A'], env)
    git(ctx, ['reset', '-q', 'HEAD', '--', STORE], env)
    const tree = git(ctx, ['write-tree'], env).trim()
    const entries = parseNameStatus(git(ctx, ['diff', '--name-status', '-z', '-M', '-l0', 'HEAD', tree]))
    if (!entries.length) throw new Fail('Незакоммиченных изменений нет: разбивать нечего.')
    const commit = git(ctx, ['commit-tree', tree, '-p', 'HEAD', '-m', `backup: full pre-split snapshot of ${source}`]).trim()
    git(ctx, ['branch', backup, commit])
    if (staged.length) git(ctx, ['reset', '-q'])

    const originalFiles = entries.map(entry => entry.path)
    const kinds = splitKinds(originalFiles)
    const now = new Date().toISOString()
    save(ctx, {
      sourceBranch: source,
      baseBranch: base,
      createdAt: now,
      updatedAt: now,
      totalFiles: { logic: kinds.logic.length, assets: kinds.assets.length },
      originalFiles,
      renames: Object.fromEntries(entries.flatMap(entry => (entry.from ? [[entry.path, entry.from]] : []))),
      blocks: [],
      unassignedFiles: [...originalFiles],
    })
    return ok(`Разбиение создано: ${kinds.logic.length} logic, ${kinds.assets.length} assets. Backup: ${backup}.`, { backup, files: kinds })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function plan(ctx: Context, file: string, cwd: string): Response {
  const state = requireState(ctx)
  const kept = state.blocks.filter(block => block.status !== 'planned' && block.status !== 'approved')
  const taken = new Set(kept.flatMap(blockFiles))
  const remaining = state.originalFiles.filter(path => !taken.has(path))
  if (!remaining.length) throw new Fail('Все файлы уже в блоках с коммитом: перепланировать нечего.')

  let input: PlanBlock[]
  try {
    input = JSON.parse(readFileSync(resolve(cwd, file), 'utf8'))
  } catch (error) {
    throw new Fail(`Не удалось прочитать ${file}: ${(error as Error).message}`)
  }
  const problems = checkPlan(input, remaining)
  if (problems.length) throw new Fail(problems.join('\n'))

  const places = layout(state.sourceBranch, state.baseBranch, kept.length, input.length)
  for (const { branch, baseBranch } of places) {
    const sha = branch === state.sourceBranch ? null : branchSha(ctx, branch)
    // Ветка из прежнего плана, ещё без своих коммитов, остаётся пригодной.
    const own = state.blocks.some(block => block.branch === branch) && sha === branchSha(ctx, baseBranch)
    if (sha && !own) throw new Fail(`Ветка ${branch} уже существует.`)
  }

  const blocks: Block[] = places.map((place, i) => ({
    ...place,
    files: splitKinds(input[i].files),
    status: 'planned',
    commitMessage: input[i].commitMessage,
    commitSha: null,
    prUrl: null,
    prTitle: null,
  }))
  const path = planPath(ctx, state.sourceBranch)
  const markdown = renderPlan(places, input, state.renames)
  mkdirSync(join(ctx.root, STORE), { recursive: true })
  writeFileSync(path, markdown)
  save(ctx, { ...state, blocks: [...kept, ...blocks], unassignedFiles: remaining })
  return ok(`План из ${blocks.length} блоков записан: ${path}. Согласуйте его, затем approve.`, { planPath: path })
}

export function approve(ctx: Context): Response {
  const state = requireState(ctx)
  const planned = state.blocks.filter(block => block.status === 'planned')
  if (!planned.length) throw new Fail('Блоков, ждущих согласования, нет.')
  if (!existsSync(planPath(ctx, state.sourceBranch))) throw new Fail('Файла плана нет: повторите plan и согласуйте его.')
  for (const block of planned) block.status = 'approved'
  state.unassignedFiles = []
  save(ctx, state)
  rmSync(planPath(ctx, state.sourceBranch), { force: true })
  return ok(`Согласовано блоков: ${planned.length}.`)
}

export function commit(ctx: Context, amend: boolean, add: string[]): Response {
  const state = requireState(ctx)
  const block = currentBlock(state)
  const allowed = amend ? ['committed', 'review-passed'] : ['approved']
  if (!allowed.includes(block.status)) throw new Fail(`Блок ${block.index} в статусе ${block.status}; нужен ${allowed.join(' или ')}.`)
  if (!amend && add.length) throw new Fail('--add работает только вместе с --amend.')
  requireNoOperation(ctx)
  const parent = expectedParent(ctx, state, block)
  const head = git(ctx, ['rev-parse', 'HEAD']).trim()
  // Ветки блока ещё нет, а HEAD — коммит предыдущего блока: создаём её (прерванный переход).
  if (!amend && !branchSha(ctx, block.branch) && head === parent) git(ctx, ['switch', '-q', '-c', block.branch])
  requireBranch(ctx, block)
  if (stagedFiles(ctx).length) throw new Fail('Индекс не пуст: снимите изменения с индекса.')
  if (!amend && parent && head !== parent) throw new Fail(`HEAD должен указывать на ${parent}: в ветке есть посторонние коммиты.`)
  if (amend && block.commitSha && git(ctx, ['rev-parse', 'HEAD']).trim() !== block.commitSha) {
    throw new Fail(`HEAD не совпадает с коммитом блока ${block.commitSha}.`)
  }

  const service = add.filter(path => path === STORE || path.startsWith(`${STORE}/`))
  if (service.length) throw new Fail(`Служебные файлы разбиения не коммитятся: ${service.join(', ')}.`)
  const fresh = [...new Set(add)].filter(path => !blockFiles(block).includes(path))
  const foreign = fresh.filter(path => state.originalFiles.includes(path) || Object.values(state.renames ?? {}).includes(path))
  if (foreign.length) throw new Fail(`Файлы другого блока: ${foreign.join(', ')}.`)

  let paths = withSources(state, blockFiles(block))
  if (amend) {
    const changed = new Set([...list(git(ctx, ['diff', '--name-only', '--no-renames', '-z', 'HEAD'])), ...list(git(ctx, ['ls-files', '--others', '--exclude-standard', '-z']))])
    const unchanged = add.filter(path => !changed.has(path))
    if (unchanged.length) throw new Fail(`Нет изменений в: ${unchanged.join(', ')}.`)
    paths = [...new Set([...paths, ...add])].filter(path => changed.has(path))
    if (!paths.length) throw new Fail('В файлах блока нечего добавить в коммит.')
  }

  try {
    git(ctx, ['add', '-A', '-f', '--', ...paths])
    git(ctx, amend ? ['commit', '-q', '--amend', '--no-edit'] : ['commit', '-q', '-m', block.commitMessage])
  } catch (error) {
    git(ctx, ['reset', '-q'])
    throw error
  }

  if (fresh.length) {
    const kinds = splitKinds(fresh)
    block.files.logic.push(...kinds.logic)
    block.files.assets.push(...kinds.assets)
    state.originalFiles.push(...fresh)
  }
  block.status = 'committed'
  block.commitSha = git(ctx, ['rev-parse', 'HEAD']).trim()
  save(ctx, state)

  const problem = mismatch(ctx, state, block)
  if (problem) return { result: 'partial', ...problem, sha: block.commitSha }
  return ok(`Блок ${block.index} закоммичен.`, { sha: block.commitSha })
}

export function reviewed(ctx: Context): Response {
  const state = requireState(ctx)
  const block = currentBlock(state)
  if (block.status !== 'committed' && block.status !== 'review-passed') throw new Fail(`Блок ${block.index} в статусе ${block.status}; нужен committed или review-passed.`)
  requireBranch(ctx, block)
  const problem = mismatch(ctx, state, block)
  if (problem) throw new Fail(`${problem.message} Исправьте коммит и повторите reviewed.`)
  block.commitSha = git(ctx, ['rev-parse', 'HEAD']).trim()
  block.status = 'review-passed'
  save(ctx, state)
  return ok(`Ревью блока ${block.index} отмечено. Дальше push и PR.`)
}

export function recordPr(ctx: Context, url: string): Response {
  const state = requireState(ctx)
  const block = currentBlock(state)
  if (block.status !== 'review-passed') throw new Fail(`Блок ${block.index} в статусе ${block.status}; нужен review-passed.`)
  if (!/^https?:\/\//.test(url)) throw new Fail('Укажите URL созданного PR.')
  requireBranch(ctx, block)
  if (block.commitSha && git(ctx, ['rev-parse', 'HEAD']).trim() !== block.commitSha) {
    throw new Fail('После ревью в ветке изменились коммиты: внесите правки через commit --amend и повторите ревью.')
  }
  block.status = 'pr-created'
  block.prUrl = url
  block.prTitle = block.commitMessage

  const next = state.blocks.find(item => item.status !== 'pr-created')
  if (next) {
    const sha = branchSha(ctx, next.branch)
    if (sha && sha !== git(ctx, ['rev-parse', 'HEAD']).trim()) throw new Fail(`Ветка ${next.branch} уже существует и расходится с текущей.`)
    git(ctx, sha ? ['switch', '-q', next.branch] : ['switch', '-q', '-c', next.branch])
    save(ctx, state)
    return ok(`PR записан. Активна ветка блока ${next.index}: ${next.branch}.`, { branch: next.branch })
  }

  const pullRequests = state.blocks.map(item => ({ index: item.index, title: item.prTitle, url: item.prUrl, head: item.branch, base: item.baseBranch }))
  rmSync(statePath(ctx, state.sourceBranch), { force: true })
  rmSync(planPath(ctx, state.sourceBranch), { force: true })
  const summary = [
    ...pullRequests.map(pr => `${pr.index}. ${pr.title} — ${pr.url}`),
    '',
    '| # | PR | Head | Base |',
    '|---|---|---|---|',
    ...pullRequests.map(pr => `| ${pr.index} | ${pr.url} | ${pr.head} | ${pr.base} |`),
  ].join('\n')
  return ok(`Разбиение завершено.\n${summary}`, { pullRequests })
}

export function status(ctx: Context): Response {
  const branch = currentBranch(ctx)
  const { state, backup } = findState(ctx, branch)
  if (backup || (!state && branch.endsWith('_backup'))) return ok('Это backup-ветка разбиения, а не рабочая.', { found: false, backup: true })
  if (!state) return ok('Разбиения для текущей ветки нет.', { found: false, backup: false })

  const block = state.blocks.find(item => item.status !== 'pr-created')
  const step = !state.blocks.length ? 'plan'
    : state.blocks.some(item => item.status === 'planned') ? (existsSync(planPath(ctx, state.sourceBranch)) ? 'approve' : 'plan')
    : !block ? 'done'
    : block.status === 'approved' ? 'commit'
    : block.status === 'committed' ? 'review'
    : block.commitSha && branchSha(ctx, block.branch) !== block.commitSha ? 'review-again'
    : 'pr'
  const next = (step === 'review' || step === 'review-again' || step === 'pr') && block && branch !== block.branch ? 'switch' : step
  const created = state.blocks.filter(item => item.status === 'pr-created').length
  const data: Record<string, unknown> = {
    found: true,
    next,
    block: block?.index ?? null,
    branch: block?.branch ?? null,
    pullRequests: `${created}/${state.blocks.length}`,
    unassigned: state.unassignedFiles.length,
    planPath: next === 'approve' ? planPath(ctx, state.sourceBranch) : null,
  }
  if (next === 'pr' && block) {
    const remote = ctx.run('git', ['remote', 'get-url', 'origin'], { cwd: ctx.root })
    const hasGh = ctx.run('gh', ['--version'], { cwd: ctx.root }).code === 0
    data.pr = {
      route: prRoute(remote.code === 0 ? remote.stdout.trim() : '', Boolean(ctx.env.FORGEJO_TOKEN), hasGh),
      base: block.baseBranch,
      head: block.branch,
      title: block.commitMessage,
    }
  }
  const pr = data.pr ? ` PR: ${JSON.stringify(data.pr)}` : ''
  return ok(`Следующий шаг: ${next}. Блок: ${block?.index ?? '—'} (${block?.branch ?? '—'}). PR: ${data.pullRequests}.${pr}`, data)
}
```

<!-- file: plugins/kit/tools/split-pr/cli/run.mts -->
```ts
import { parseArgs } from 'node:util'
import { approve, commit, init, plan, recordPr, reviewed, status } from '../src/commands.mts'
import type { Response } from '../src/commands.mts'
import { Fail, processRunner } from '../src/core.mts'
import type { Context, Runner } from '../src/core.mts'

const USAGE = 'Команды: init --base <ветка> [--unstage], plan <blocks.json>, approve, commit [--amend] [--add <путь>], reviewed, record-pr <url>, status.'

// Флаги и число позиционных аргументов каждой команды.
const COMMANDS: Record<string, { flags: string[]; args: number }> = {
  init: { flags: ['base', 'unstage'], args: 0 },
  plan: { flags: [], args: 1 },
  approve: { flags: [], args: 0 },
  commit: { flags: ['amend', 'add'], args: 0 },
  reviewed: { flags: [], args: 0 },
  'record-pr': { flags: [], args: 1 },
  status: { flags: [], args: 0 },
}

interface Io { cwd: string; out(text: string): void; env?: NodeJS.ProcessEnv; runner?: Runner }

export function run(argv: string[], io: Io): number {
  const text = argv.includes('--text')
  const print = (response: Response | { result: 'blocked'; message: string }): number => {
    const options = 'options' in response ? (response.options as string[]).map((option, i) => `${i + 1}. ${option}`) : []
    io.out(text ? [response.message, ...('question' in response ? [response.question] : []), ...options].join('\n') : JSON.stringify(response))
    return response.result === 'ok' ? 0 : response.result === 'partial' ? 1 : 2
  }

  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        text: { type: 'boolean' },
        base: { type: 'string' },
        unstage: { type: 'boolean' },
        amend: { type: 'boolean' },
        add: { type: 'string', multiple: true },
      },
    })
    const [name, ...rest] = positionals
    const spec = Object.hasOwn(COMMANDS, name ?? '') ? COMMANDS[name] : undefined
    const unknown = Object.keys(values).filter(flag => flag !== 'text' && !spec?.flags.includes(flag))
    if (!spec || rest.length !== spec.args || unknown.length) throw new Fail(USAGE)
    if (name === 'init' && !values.base?.trim()) throw new Fail('Укажите --base <ветка>.')

    const env = io.env ?? process.env
    const runner = io.runner ?? processRunner({ ...process.env, ...env })
    const top = runner('git', ['rev-parse', '--show-toplevel'], { cwd: io.cwd })
    if (top.code !== 0) throw new Fail('Это не Git-репозиторий.')
    const ctx: Context = { root: top.stdout.trim(), run: runner, env }

    switch (name) {
      case 'init': return print(init(ctx, values.base!, values.unstage ?? false))
      case 'plan': return print(plan(ctx, rest[0], io.cwd))
      case 'approve': return print(approve(ctx))
      case 'commit': return print(commit(ctx, values.amend ?? false, values.add ?? []))
      case 'reviewed': return print(reviewed(ctx))
      case 'record-pr': return print(recordPr(ctx, rest[0]))
      default: return print(status(ctx))
    }
  } catch (error) {
    return print({ result: 'blocked', message: error instanceof Error ? error.message : String(error) })
  }
}
```

<!-- file: plugins/kit/tools/split-pr/cli/main.mts -->
```ts
import { run } from './run.mts'

process.exitCode = run(process.argv.slice(2), {
  cwd: process.cwd(),
  out: text => process.stdout.write(`${text}\n`),
})
```

<!-- plan-review:end -->

<!-- plan-review:tests -->

- [ ] **Step 4: Прогон**

Run: `node --test 'plugins/kit/tools/split-pr/test/*.test.mts'`
Expected: PASS.

<!-- plan-review:end -->

<!-- plan-review:implementation -->

### Task 3: Тонкий скилл и документация

**Files:**
- Modify: `plugins/kit/skills/splitting-pr/SKILL.md`, `plugins/kit/tools/CONVENTIONS.md`, `CLAUDE.md`
- Delete: `plugins/kit/skills/splitting-pr/references/block-cycle.md`, `references/resuming.md`

Тестов нет: только Markdown.

- [ ] **Step 1: Переписать `SKILL.md`**

Frontmatter (`name`, `description`) сохраняется. Тело целиком заменяется на:

```markdown
# Splitting PR

Turns one large uncommitted diff into a stacked chain of small PRs. Retroactive only: with no uncommitted diff, say so and stop. The tool owns the file list, the state, the nothing-lost check and local git (backup branch, block commits, block branches). You own grouping, approval, review, push and PR creation.

CLI: `node <base>/../../tools/split-pr/cli/main.mts <command>`, where `<base>` is this skill's base directory. JSON by default, `--text` for people. Exit codes: `0` done, `1` done only partly, `2` refused. On `needs-input` ask the user the question with its options. Do not edit the state file by hand and do not work around a refusal.

Start with `status` and tell the user what it found before acting. `found: false` means a new split.

## Plan

1. `init --base <branch>`: ask the user for the base if it is not obvious.
2. Read the diff and write the blocks to a JSON file under `.claude/pr-split/`. Array order is stack order: a block may depend only on itself and earlier blocks.
   `[{"commitMessage": "...", "reason": "...", "files": ["..."], "notes": {"path": "..."}, "capExceededReason": null}]`
   Keeping coupled files together outranks the cap of 15 logic files; to exceed it, name the coupling in `capExceededReason` and point it out to the user. Commit messages follow `rules/base/git-and-commits.md`; they are approved here, once, and become the PR titles.
3. `plan <file>`, then open the returned plan file in Plannotator with the approval gate. `approved` → `approve`. Annotations → change the JSON, run `plan` again, reopen the same plan file. Dismissed → stop.

## Block loop (`next` from `status`)

- `commit` → `commit`.
- `plan` with blocks already drafted → the plan file is gone: run `plan` again and get it approved.
- A partial `commit` (exit `1`) or a refused `reviewed` → show the user the difference, fix the commit, then `reviewed`. `review-again` → the branch moved after the review: check the commits with the user, review the last commit again, then `reviewed`. `switch` → check out the returned `branch` first. Never run `reviewed` for a commit that was not reviewed.
- `review` → review exactly the last commit (`plannotator-review` with `--git --diff-type last-commit`; the default diff would include the later blocks). Apply fixes with `commit --amend [--add <new file>]` and review again. With nothing to fix, ask the user whether to continue, then `reviewed`.
- `pr` → `git push -u origin <head>`, then create the PR with the returned `route`, `base`, `head` and `title`; the body is written by the PR flow. `github`: `gh pr create`. `forgejo`: the Forgejo API with `$FORGEJO_TOKEN`, never print its value. `manual`: ask the user to open the PR and paste the URL. Then `record-pr <url>`.

A rejected pre-push hook is the only build check of a block: show its output and let the user decide (fix with `commit --amend`, or re-plan the blocks that have no commit with `plan`). Never use `--no-verify`. This skill runs no build, lint or tests of its own.

After the last `record-pr`, show the user the returned summary. The `<branch>_backup` branch stays: it is the user's to delete.
```

- [ ] **Step 2: Уточнить `CONVENTIONS.md`**

Было:

```markdown
За агентом остаются выбор, требующий суждения, разговор с пользователем и действия, которым нужно его разрешение (коммит, push).
```

Стало:

```markdown
За агентом остаются выбор, требующий суждения, разговор с пользователем и действия, которым нужно его разрешение (коммит, push). Команда может сделать локальный коммит сама, если пользователь уже согласовал именно его (так работает `split-pr`: сообщения коммитов согласуются вместе с планом). Push остаётся за агентом.
```

- [ ] **Step 3: Дополнить `CLAUDE.md`**

Добавить в список «What this repository is» после строки про `plugins/kit/tools/roadmap/`:

```markdown
- `plugins/kit/tools/split-pr/` — splits an uncommitted diff into a stacked chain of blocks for `splitting-pr` (`init`, `plan`, `approve`, `commit`, `reviewed`, `record-pr`, `status`). Node 24, no dependencies.
```

Добавить в конец раздела «Commands»:

````markdown
Run the tests of the split-pr tool:
```bash
node --test 'plugins/kit/tools/split-pr/test/*.test.mts'
```
````

- [ ] **Step 4: Итоговая проверка**

Run: `node --test 'plugins/kit/tools/split-pr/test/*.test.mts' 'tests/*.test.mjs' 'plugins/kit/tools/kit/test/*.test.mts' && claude plugin validate plugins/kit`
Expected: все тесты проходят, плагин валиден.

<!-- plan-review:end -->
