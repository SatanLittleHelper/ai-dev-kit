import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { typescript } from '../configs/lint/typescript.mjs';

const root = fileURLToPath(new URL('./fixtures/lint-consumer/', import.meta.url));
const { ESLint } = createRequire(join(root, 'package.json'))('eslint');
const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: typescript(root) });
async function lint(code, rule, file = 'src/app.ts') {
  const [result] = await eslint.lintText(code, { filePath: join(root, file) });
  return result.messages.filter(message => message.ruleId === rule);
}

test('запрещает non-null assertion и разрешает поле DTO', async () => {
  assert.equal((await lint('const x = value!;', '@typescript-eslint/no-non-null-assertion')).length, 1);
  assert.equal((await lint('class Dto { field!: string; }', '@typescript-eslint/no-non-null-assertion')).length, 0);
});

test('запрещает суффикс Interface в интерфейсах и псевдонимах', async () => {
  assert.equal((await lint('interface UserInterface {}\ntype TeamInterface = string;', '@typescript-eslint/naming-convention')).length, 2);
  assert.equal((await lint('interface User {}\ntype Team = string;', '@typescript-eslint/naming-convention')).length, 0);
});

test('обычный объект описывается интерфейсом, композиции и объединения допустимы', async () => {
  const rule = '@typescript-eslint/consistent-type-definitions';
  assert.equal((await lint('type User = { name: string }; type Box<T> = { value: T };', rule)).length, 2);
  const code = "interface User { name: string }\ntype Status = 'draft' | 'submitted';\ntype WithId<T> = T & { id: number };\ntype Pair = [number, number];";
  assert.equal((await lint(code, rule)).length, 0);
});

test('запрещает подавления TypeScript', async () => {
  const code = '// @ts-nocheck\n// @ts-ignore\nconst a = 1;\n// @ts-expect-error\nconst b = 2;';
  assert.equal((await lint(code, '@typescript-eslint/ban-ts-comment')).length, 3);
});

test('production-правила не применяются к тестам и stories', async () => {
  for (const file of ['src/app.spec.ts', 'src/app.test.ts', 'src/app.stories.ts', 'src/app.e2e-spec.ts']) {
    assert.equal((await lint('const x = value!;', '@typescript-eslint/no-non-null-assertion', file)).length, 0);
  }
});

test('наборы NestJS и Angular исключают e2e, сохраняя правила для обычных файлов', async () => {
  const { nestjs } = await import('../configs/lint/nestjs.mjs');
  const { angular } = await import('../configs/lint/angular.mjs');
  for (const blocks of [nestjs(root), angular(root)]) {
    const instance = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: [...typescript(root), ...blocks] });
    const rule = blocks[0].rules['kit/no-raw-cron'] ? 'kit/no-raw-cron' : 'kit/signal-io';
    const code = rule === 'kit/no-raw-cron'
      ? "import { Cron } from '@nestjs/schedule'; class J { @Cron('* * * * *') run() {} }"
      : "import { Input } from '@angular/core'; class C { @Input() name: string; }";
    const normal = await instance.lintText(code, { filePath: join(root, 'src/app.ts') });
    const e2e = await instance.lintText(code, { filePath: join(root, 'src/app.e2e-spec.ts') });
    assert.ok(normal[0].messages.some(message => message.ruleId === rule), rule);
    assert.ok(!e2e[0].messages.some(message => message.ruleId === rule), rule);
  }
});

test('ограничивает параметры функций и методов, кроме конструкторов и сигнатур', async () => {
  const code = 'function f(a: A,b: B,c: C,d: D) {}\nclass C { constructor(a: A,b: B,c: C,d: D) {} m(a: A,b: B,c: C,d: D) {} }\ninterface I { m(a: A,b: B,c: C,d: D): void }';
  assert.equal((await lint(code, 'kit/max-params')).length, 2);
  assert.equal((await lint('const f = (a: A, b: B, c: C) => 1;', 'kit/max-params')).length, 0);
  assert.equal((await lint('function f(this: void, a: A, b: B, c: C) {}', 'kit/max-params')).length, 0);
});

test('запрещает строковое расписание только в Nest Cron', async () => {
  const { nestjs } = await import('../configs/lint/nestjs.mjs');
  const instance = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: [...typescript(root), ...nestjs(root)] });
  async function cron(code) {
    const [result] = await instance.lintText(code, { filePath: join(root, 'src/job.ts') });
    return result.messages.filter(message => message.ruleId === 'kit/no-raw-cron');
  }
  assert.equal((await cron("import { Cron as Schedule } from '@nestjs/schedule'; class J { @Schedule('* * * * *') run() {} } ")).length, 1);
  assert.equal((await cron("import { Cron } from '@nestjs/schedule'; class J { @Cron(schedule) run() {} } ")).length, 0);
  assert.equal((await cron("import { Cron } from 'other'; class J { @Cron('* * * * *') run() {} } ")).length, 0);
});

