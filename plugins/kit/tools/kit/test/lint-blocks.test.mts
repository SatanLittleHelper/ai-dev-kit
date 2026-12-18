import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { applyBlocks, ESLINT_OPENER, type Blocks } from '../src/lint-configs/blocks.mts'

const blocks = (rule: string): Blocks => ({ imports: ["import a from './a.mjs';"], rules: [`...${rule}(kitRoot),`] })
const text = (edited: ReturnType<typeof applyBlocks>): string => {
  assert.ok('text' in edited, JSON.stringify(edited))
  return edited.text
}

describe('lint-configs: маркер-блоки', () => {
  test('вставка: импорты сверху, набор в начале массива, правила проекта ниже', () => {
    const source = "import x from 'x';\n\nexport default [\n  { rules: { 'no-console': 'error' } },\n];\n"
    const result = text(applyBlocks(source, blocks('ts'), ESLINT_OPENER))
    assert.ok(result.startsWith('// ai-dev-kit:imports:start\n'))
    assert.ok(result.indexOf('// ai-dev-kit:rules:end') < result.indexOf('no-console'))
    assert.ok(result.indexOf('export default [') < result.indexOf('// ai-dev-kit:rules:start'))
    assert.ok(result.includes("import x from 'x';"))
  })

  test('повторный вызов с теми же блоками ничего не меняет', () => {
    const once = text(applyBlocks('export default [\n];\n', blocks('ts'), ESLINT_OPENER))
    assert.equal(text(applyBlocks(once, blocks('ts'), ESLINT_OPENER)), once)
  })

  test('другой набор заменяет содержимое блока и сохраняет остальное', () => {
    const once = text(applyBlocks('export default [\n  { files: [] },\n];\n', blocks('ts'), ESLINT_OPENER))
    const twice = text(applyBlocks(once, blocks('nest'), ESLINT_OPENER))
    assert.ok(twice.includes('...nest(kitRoot),'))
    assert.ok(!twice.includes('...ts(kitRoot),'))
    assert.ok(twice.includes('{ files: [] }'))
    assert.equal(twice.split('ai-dev-kit:rules:start').length, 2)
  })

  test('символы $ в блоках не интерпретируются при замене', () => {
    const once = text(applyBlocks('export default [\n];\n', blocks('ts'), ESLINT_OPENER))
    const twice = text(applyBlocks(once, { imports: ["import a from './$&.mjs';"], rules: ['...$1(kitRoot),'] }, ESLINT_OPENER))
    assert.ok(twice.includes("'./$&.mjs'") && twice.includes('...$1(kitRoot),'))
  })

  test('повреждённые или неполные маркеры — manual, текст не возвращается', () => {
    const broken = '// ai-dev-kit:imports:start\nexport default [\n];\n'
    assert.ok('manual' in applyBlocks(broken, blocks('ts'), ESLINT_OPENER))
    const half = text(applyBlocks('export default [\n];\n', blocks('ts'), ESLINT_OPENER)).replace(/\/\/ ai-dev-kit:rules:start\n.*\n.*end/s, '')
    assert.ok('manual' in applyBlocks(half, blocks('ts'), ESLINT_OPENER))
  })

  test('вызов-форма Nx: `export default tseslint.config(` — правила первым аргументом', () => {
    const source = "import tseslint from 'typescript-eslint';\n\nexport default tseslint.config(\n  { ignores: ['dist'] },\n);\n"
    const once = text(applyBlocks(source, blocks('ts'), ESLINT_OPENER))
    assert.ok(once.indexOf('tseslint.config(') < once.indexOf('// ai-dev-kit:rules:start'))
    assert.ok(once.indexOf('// ai-dev-kit:rules:end') < once.indexOf('{ ignores'))
    assert.equal(text(applyBlocks(once, blocks('ts'), ESLINT_OPENER)), once)
    assert.ok('text' in applyBlocks('export default defineConfig([\n]);\n', blocks('ts'), ESLINT_OPENER))
  })

  test('нестандартный экспорт — manual', () => {
    assert.ok('manual' in applyBlocks('module.exports = [];\n', blocks('ts'), ESLINT_OPENER))
    assert.ok('manual' in applyBlocks('export default config;\n', blocks('ts'), ESLINT_OPENER))
    // объект-экспорт (Prettier-форма) линтерский опener не берёт
    assert.ok('manual' in applyBlocks('export default { rules: {} };\n', blocks('ts'), ESLINT_OPENER))
  })

  test('compact-форма массива: скобка не в конце строки — блок раскрывает её', () => {
    const source = "import angularConfig from '../../eslint.angular.config.mjs';\n\nexport default [...angularConfig];\n"
    const once = text(applyBlocks(source, blocks('angular'), ESLINT_OPENER))
    assert.ok(once.startsWith('// ai-dev-kit:imports:start\n'))
    assert.match(once, /export default \[\n {2}\/\/ ai-dev-kit:rules:start/)
    assert.ok(once.includes('...angularConfig];'))
    assert.equal(text(applyBlocks(once, blocks('angular'), ESLINT_OPENER)), once)
  })

  test('compact-форма вызова и однострочный массив с объектом', () => {
    const call = text(applyBlocks("export default tseslint.config([{ rules: {} }]);\n", blocks('ts'), ESLINT_OPENER))
    assert.ok(call.includes('...ts(kitRoot),'))
    assert.ok(call.includes('{ rules: {} }'));
    const arr = text(applyBlocks('export default [{}];\n', blocks('ts'), ESLINT_OPENER))
    assert.ok(arr.includes('...ts(kitRoot),'))
    assert.ok(arr.includes('{}];'))
  })

  test('пробелы после скобки и перевод строки ниже — обычная вставка, не compact', () => {
    const source = 'export default [   \n  { files: [] },\n];\n'
    const once = text(applyBlocks(source, blocks('ts'), ESLINT_OPENER))
    assert.match(once, /export default \[ {3}\n {2}\/\/ ai-dev-kit:rules:start/)
    assert.ok(once.includes('{ files: [] }'))
  })
})
