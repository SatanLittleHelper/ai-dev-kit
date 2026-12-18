import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { typescript } from '../configs/lint/typescript.mjs';

const root = fileURLToPath(new URL('./fixtures/lint-consumer/', import.meta.url));
const { ESLint } = createRequire(join(root, 'package.json'))('eslint');
async function lint(code, override = {}) {
  const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: [...typescript(root), override] });
  const [result] = await eslint.lintText(code, { filePath: join(root, 'src/example.constants.ts') });
  return result.messages.filter(message => message.ruleId === 'kit/constants-only');
}

test('разрешает данные и простые вычисления', async () => {
  const code = "import { A } from './a'; export const TTL = 60 * 1000; const x = { name: `prefix-${A}`, enabled: A && true, values: [1, 2] };";
  assert.equal((await lint(code)).length, 0);
});

test('запрещает логику на любом уровне', async () => {
  for (const code of ['function f() {}', 'class A {}', 'call()', 'const x = call()', 'const x = { value: nested() }', 'const x = [...items]', 'const x = { ...items }', 'const x = new Date()', 'const x = { get value() { return 1 } }', 'const x = () => 1', 'const x = (a = 1)', 'const x = class {}', 'const x = tag`value`']) {
    assert.ok((await lint(code)).length > 0, code);
  }
});

test('правило можно отключить в локальной конфигурации', async () => {
  assert.equal((await lint('const x = call()', { rules: { 'kit/constants-only': 'off' } })).length, 0);
});
