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

test('пересечение с объектным литералом описывается интерфейсом', async () => {
  const rule = 'kit/no-object-intersection';
  const code = 'type Row = Base & { id: number };\ntype Draft = { name: string } & Base;\ntype Reloadable = Resource<unknown> & { reload(): boolean };';
  assert.equal((await lint(code, rule)).length, 3);
});

test('generic-композиции, пересечения ссылок и объединения допустимы', async () => {
  const code = "type WithId<T> = T & { id: number };\ntype Both = Left & Right;\ntype Status = 'draft' | 'submitted';\ninterface User extends Base { id: number }";
  assert.equal((await lint(code, 'kit/no-object-intersection')).length, 0);
});

test('пересечения, которые нельзя выразить интерфейсом, допустимы', async () => {
  const code = 'type Id = string & { __brand: true };\ntype Amount = number & { readonly unit: string };\ntype Text = string & {};\ntype Either = (Left | Right) & { id: number };';
  assert.equal((await lint(code, 'kit/no-object-intersection')).length, 0);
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

async function count(code) {
  const [result] = await eslint.lintText(code, { filePath: join(root, 'src/app.ts') });
  assert.deepEqual(result.messages.filter(message => message.fatal), [], code);
  return result.messages.filter(message => message.ruleId === 'kit/max-params').length;
}
const four = 'a: A, b: B, c: C, d: D';

test('ограничивает параметры конструкторов обычных классов', async () => {
  for (const code of [
    `class C { constructor(${four}) {} }`,
    `const C = class { constructor(${four}) {} };`,
    'class C { constructor(private a: A, private b: B, readonly c: C, public d: D) {} }',
  ]) assert.equal(await count(code), 1, code);
  const [message] = await lint(`class C { constructor(${four}) {} }`, 'kit/max-params');
  assert.equal(message.severity, 2);
});

test('пропускает только конструктор декорированного класса', async () => {
  for (const code of [
    `@Injectable() class C { constructor(${four}) {} }`,
    `const C = @Injectable() class { constructor(${four}) {} };`,
    `@Entity() class User { constructor(${four}) {} }`,
  ]) assert.equal(await count(code), 0, code);
  assert.equal(await count(`@Injectable() class C { m(${four}) {} }`), 1);
});

test('не проверяет функции с декорированным параметром', async () => {
  for (const code of [
    "class C { update(@Param('id') id: A, b: B, c: C, d: D) {} }",
    'class C { constructor(@Inject(TOKEN) private a: A, b: B, c: C, d: D) {} }',
    'class C { m(a: A, b: B, c: C, @Query() d: D = fallback) {} }',
  ]) assert.equal(await count(code), 0, code);
});

test('ограничивает параметры функций всех форм', async () => {
  for (const code of [
    `function f(${four}) {}`,
    `const f = function (${four}) {};`,
    `const f = (${four}) => 1;`,
    `class C { m(${four}) {} }`,
    `function f(this: void, ${four}) {}`,
  ]) assert.equal(await count(code), 1, code);
});

test('не считает ошибкой три параметра и сигнатуры интерфейса', async () => {
  for (const code of [
    'const f = (a: A, b: B, c: C) => 1;',
    'function f(this: void, a: A, b: B, c: C) {}',
    'class C { constructor(a: A, b: B, c: C) {} }',
    `interface I { m(${four}): void }`,
  ]) assert.equal(await count(code), 0, code);
});

test('чужую сигнатуру разрешает подавить одной директивой', async () => {
  const signature = 'const handler = (\n  err: Error,\n  req: Request,\n  res: Response,\n  next: NextFunction,\n) => {};';
  const directive = '// eslint-disable-next-line kit/max-params -- Express error middleware\n';
  assert.equal(await count(signature), 1);
  assert.equal(await count(directive + signature), 0);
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

