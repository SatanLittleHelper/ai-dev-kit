import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

test('зависимость разрешается относительно корня потребителя', () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-consumer-'));
  try {
    mkdirSync(join(root, 'fixture'));
    mkdirSync(join(root, 'node_modules', 'kit-probe'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{}');
    writeFileSync(join(root, 'node_modules', 'kit-probe', 'index.js'), 'module.exports = "project"');
    const moduleUrl = new URL('../configs/lint/resolve.mjs', import.meta.url).href;
    const script = join(root, 'run.mjs');
    writeFileSync(script, `import { load } from ${JSON.stringify(moduleUrl)}; console.log(load(${JSON.stringify(root)}, 'kit-probe'));`);
    const run = cwd => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
    const fromRoot = run(root);
    const fromNested = run(join(root, 'fixture'));
    assert.equal(fromRoot.status, 0, fromRoot.stderr);
    assert.equal(fromNested.status, 0, fromNested.stderr);
    assert.equal(fromRoot.stdout, 'project\n');
    assert.equal(fromNested.stdout, fromRoot.stdout);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('локальная настройка имеет приоритет над базовым правилом', async () => {
  const root = fileURLToPath(new URL('./fixtures/lint-consumer/', import.meta.url));
  const { ESLint } = createRequire(join(root, 'package.json'))('eslint');
  const { typescript } = await import('../configs/lint/typescript.mjs');
  const baseline = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: typescript(root) });
  const [before] = await baseline.lintText('let x = 1; console.log(x);', { filePath: join(root, 'src/test.ts') });
  assert.ok(before.messages.some(message => message.ruleId === 'prefer-const'));
  const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: [
    ...typescript(root), { files: ['**/*.ts'], rules: { 'prefer-const': 'off' } },
  ] });
  const [result] = await eslint.lintText('let x = 1; console.log(x);', { filePath: join(root, 'src/test.ts') });
  assert.ok(!result.messages.some(message => message.ruleId === 'prefer-const'));
});

test('сообщает пакет и команду установки при отсутствии зависимости', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-consumer-'));
  try {
    writeFileSync(join(root, 'package.json'), '{}');
    const { load } = await import('../configs/lint/resolve.mjs');
    assert.throws(() => load(root, 'kit-package-that-does-not-exist'), /npm install -D kit-package-that-does-not-exist/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('общие настройки Prettier допускают локальное переопределение', async () => {
  const root = fileURLToPath(new URL('./fixtures/lint-consumer/', import.meta.url));
  const prettier = createRequire(join(root, 'package.json'))('prettier');
  const { default: config } = await import('../configs/prettier.mjs');
  const output = await prettier.format("const text = 'hello'", { ...config, singleQuote: false, parser: 'babel' });
  assert.equal(output, 'const text = "hello";\n');
});

test('несовместимая версия ESLint сообщает поддерживаемую версию', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-eslint-version-'));
  try {
    mkdirSync(join(root, 'node_modules', 'eslint'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{}');
    writeFileSync(join(root, 'node_modules', 'eslint', 'package.json'), JSON.stringify({ name: 'eslint', version: '10.0.0' }));
    const { typescript } = await import('../configs/lint/typescript.mjs');
    assert.throws(() => typescript(root), /eslint@9/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
