import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { OC, REG, makeRepo, write } from './fixtures.mts'
import { validate } from '../src/validate.mts'
import { expectDrift, expectParity } from './support.mts'

test('U33 несуществующий канонический ./-путь и путь вне корня', () => {
  const root = makeRepo(r => rmSync(join(r, 'mods/pr-flow'), { recursive: true }))
  expectDrift(validate(root), 'fs-paths', undefined, /mods\/pr-flow/)
  mkdirSync(join(root, 'mods/pr-flow'), { recursive: true })
  expectParity(validate(root))
  // H2: «внутри корня» обеспечивает FS-слой по realpath, а не строка inRoot: симлинк на
  // СУЩЕСТВУЮЩИЙ объект вне дерева — тоже дрейф (иначе `./link → ../outside` проходил бы)
  const outside = mkdtempSync(join(dirname(root), 'kit-outside-'))
  write(outside, 'placeholder', '')
  rmSync(join(root, 'mods/pr-flow'), { recursive: true })
  symlinkSync(outside, join(root, 'mods/pr-flow'), 'dir')
  expectDrift(validate(root), 'fs-paths', undefined, /mods\/pr-flow/)
  rmSync(join(root, 'mods/pr-flow'))
  mkdirSync(join(root, 'mods/pr-flow'), { recursive: true })
  expectParity(validate(root))
})

test('U34 несуществующий путь delivery.codex.source', () => {
  const root = makeRepo(r => rmSync(join(r, 'plugins/pr-flow-codex'), { recursive: true }))
  expectDrift(validate(root), 'fs-paths', undefined, /pr-flow-codex/)
  mkdirSync(join(root, 'plugins/pr-flow-codex'), { recursive: true })
  expectParity(validate(root))
})

test('U35 несуществующий skillsFrom', () => {
  // карточка: skillsFrom = ./plugins/kit/skills-ghost, каталога нет; OpenCode-фикстура
  // согласована (в ней тот же ghost) — в отчёте остаётся ровно дрейф fs-paths
  const root = makeRepo(r => {
    write(r, REG, readFileSync(join(r, REG), 'utf8').replace('"skillsFrom": "./plugins/kit/skills"', '"skillsFrom": "./plugins/kit/skills-ghost"'))
    write(r, OC, readFileSync(join(r, OC), 'utf8').replaceAll('"./plugins/kit/skills"', '"./plugins/kit/skills-ghost"'))
  })
  expectDrift(validate(root), 'fs-paths', undefined, /skills-ghost/)
  write(root, REG, readFileSync(join(root, REG), 'utf8').replace('"skillsFrom": "./plugins/kit/skills-ghost"', '"skillsFrom": "./plugins/kit/skills"'))
  write(root, OC, readFileSync(join(root, OC), 'utf8').replaceAll('"./plugins/kit/skills-ghost"', '"./plugins/kit/skills"'))
  expectParity(validate(root))
})

test('U36 каталог скилла без записи', () => {
  const root = makeRepo(r => mkdirSync(join(r, 'plugins/kit/skills/new-skill'), { recursive: true }))
  expectDrift(validate(root), 'fs-inventory', undefined, /new-skill/)
  rmSync(join(root, 'plugins/kit/skills/new-skill'), { recursive: true })
  expectParity(validate(root))
})

test('U37 запись скилла без каталога', () => {
  const root = makeRepo(r => rmSync(join(r, 'plugins/kit/skills/roadmap'), { recursive: true }))
  expectDrift(validate(root), 'fs-inventory', undefined, /«roadmap»/)
  mkdirSync(join(root, 'plugins/kit/skills/roadmap'), { recursive: true })
  expectParity(validate(root))
})

test('U38 каталог инструмента с cli/main.mts без записи', () => {
  const root = makeRepo(r => write(r, 'plugins/kit/tools/absent/cli/main.mts', ''))
  expectDrift(validate(root), 'fs-inventory', undefined, /absent/)
  rmSync(join(root, 'plugins/kit/tools/absent'), { recursive: true })
  expectParity(validate(root))
})

test('U39 запись tool без cli/main.mts у каталога', () => {
  const root = makeRepo(r => rmSync(join(r, 'plugins/kit/tools/flow/cli/main.mts')))
  expectDrift(validate(root), 'fs-inventory', undefined, /«flow»/)
  write(root, 'plugins/kit/tools/flow/cli/main.mts', '')
  expectParity(validate(root))
})

test('U40 служебный каталог без cli/main.mts и без записи молчит', () => {
  const root = makeRepo(r => write(r, 'plugins/kit/tools/shared/readme.md', ''))
  expectParity(validate(root))
  write(root, 'plugins/kit/tools/shared/cli/main.mts', '')
  expectDrift(validate(root), 'fs-inventory', undefined, /«shared»/)
  rmSync(join(root, 'plugins/kit/tools/shared/cli'), { recursive: true })
  expectParity(validate(root))
})

test('U41 rule-запись без файла и каталога', () => {
  const root = makeRepo(r => { rmSync(join(r, 'rules/core.md')); rmSync(join(r, 'rules/base'), { recursive: true }) })
  expectDrift(validate(root), 'fs-inventory', undefined, /«core»/)
  write(root, 'rules/core.md', ''); mkdirSync(join(root, 'rules/base'), { recursive: true })
  expectParity(validate(root))
})

test('U42 файл правила без записи', () => {
  const root = makeRepo(r => write(r, 'rules/extra.md', ''))
  expectDrift(validate(root), 'fs-inventory', undefined, /«extra»/)
  rmSync(join(root, 'rules/extra.md'))
  expectParity(validate(root))
})

test('U43 обе допустимые формы пути rule паритетны', () => {
  const root = makeRepo()
  expectParity(validate(root)) // rule:core ↔ rules/core.md и rule:base ↔ rules/base/
  const core = join(root, 'rules/core.md')
  rmSync(core)
  mkdirSync(core)
  expectDrift(validate(root), 'fs-inventory', undefined, /файл \.\/rules\/core\.md/)
  rmSync(core, { recursive: true })
  write(root, 'rules/core.md', '')
  expectParity(validate(root))
})
