import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { OC, baseEntries, makeRepo, write } from './fixtures.mts'
import { projectOpenCode } from '../src/project.mts'
import { stripJsonc } from '../src/jsonc.mts'
import { validate } from '../src/validate.mts'
import { expectDrift, expectParity } from './support.mts'

const sub = (root: string, from: string, to: string) => write(root, OC, readFileSync(join(root, OC), 'utf8').replaceAll(from, to))

test('U52 проекция OpenCode: skillsFrom без kind-фильтра, plugins только mod, false исключён', () => {
  assert.deepEqual(projectOpenCode(baseEntries()), {
    skills: ['./plugins/kit/skills'],
    plugins: ['./mods/quick-actions-opencode'],
  }) // pr-flow исключён (opencode=false)
})

test('U14 лишний путь в skills[] OpenCode', () => {
  const root = makeRepo(r => sub(r, '"./plugins/kit/skills"', '"./plugins/kit/skills", "./plugins/other/skills"'))
  const r = validate(root)
  expectDrift(r, 'parity-opencode', 'opencode', /other\/skills/)
  const f = r.findings.find(x => x.check === 'parity-opencode')
  assert.ok(f)
  assert.match(f.actual ?? '', /other\/skills/, 'лишний путь не в actual (массив файла)') // карточка: expected = проекция, actual = массив файла
  assert.doesNotMatch(f.expected ?? '', /other\/skills/, 'лишний путь просочился в expected (проекцию)')
  sub(root, '"./plugins/kit/skills", "./plugins/other/skills"', '"./plugins/kit/skills"')
  expectParity(validate(root))
})

test('U15 исключённый mod в plugins[] OpenCode', () => {
  // delivery.opencode = false у pr-flow; его путь просочился в конфиг
  const root = makeRepo(r => sub(r, '"./mods/quick-actions-opencode"', '"./mods/quick-actions-opencode", "./mods/pr-flow-opencode"'))
  expectDrift(validate(root), 'parity-opencode', 'opencode', /pr-flow/)
  sub(root, ', "./mods/pr-flow-opencode"', '')
  expectParity(validate(root))
})

test('U16 ожидаемый mod выпал из plugins[] OpenCode', () => {
  // поле остаётся на месте с пустым массивом (в базовой фикстуре есть ещё keys
  // skills/commands — замена через ',' ломала бы их, поэтому чиним только значение поля)
  const root = makeRepo(r => sub(r, '"plugins": ["./mods/quick-actions-opencode"]', '"plugins": []'))
  const r = validate(root)
  expectDrift(r, 'parity-opencode', 'opencode', /quick-actions-opencode/)
  const f = r.findings.find(x => x.check === 'parity-opencode')
  assert.ok(f)
  assert.match(f.expected ?? '', /quick-actions-opencode/, 'карточка: expected — путь из проекции') // карточка обещает expected = путь
  assert.doesNotMatch(f.actual ?? '', /quick-actions-opencode/, 'путь должен отсутствовать в actual (пустой массив файла)')
  sub(root, '"plugins": []', '"plugins": ["./mods/quick-actions-opencode"]')
  expectParity(validate(root))
})

test('U17 JSONC с комментариями и хвостовой запятой сверяется, а не пропускается', () => {
  expectParity(validate(makeRepo())) // базовый OC-файл — JSONC с //, хвостовой запятой и лишним ключом commands
  // M6: настоящая хвостовая запятая (после элемента) зачищается, запятая БЕЗ элемента — остаётся:
  // битый артефакт обязан дать код 2, а не тихую пустую проекцию.
  const withTrailingComma = '{"skills":["a",],"plugins":[],}'
  assert.doesNotThrow(() => JSON.parse(stripJsonc(withTrailingComma)), 'stripJsonc должен убрать хвостовые запятые')
  assert.deepEqual(JSON.parse(stripJsonc(withTrailingComma)), { skills: ['a'], plugins: [] })
  assert.throws(() => JSON.parse(stripJsonc('{"skills":[,],"plugins":[]}')), /,/, '[,] обязан оставаться невалидным')
  assert.throws(() => JSON.parse(stripJsonc('{"skills":[],\n//c\n,}')), /./, `двойная запятая не хвостовая: ${stripJsonc('{"skills":[],\n//c\n,}')}`)
  const root = makeRepo(r => sub(r, './mods/quick-actions-opencode', './mods/quick-actions-ghost'))
  expectDrift(validate(root), 'parity-opencode', 'opencode', /quick-actions-ghost/)
  sub(root, './mods/quick-actions-ghost', './mods/quick-actions-opencode')
  expectParity(validate(root))
})
