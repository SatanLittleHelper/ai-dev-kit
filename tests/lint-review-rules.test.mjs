import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { typescript } from '../configs/lint/typescript.mjs';
import { angular } from '../configs/lint/angular.mjs';

const root = fileURLToPath(new URL('./fixtures/lint-consumer/', import.meta.url));
const { ESLint } = createRequire(join(root, 'package.json'))('eslint');
const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: [...typescript(root), ...angular(root)] });

async function count(code, rule, file = 'src/app.ts') {
  const [result] = await eslint.lintText(code, { filePath: join(root, file) });
  assert.deepEqual(result.messages.filter(message => message.fatal), [], code);
  return result.messages.filter(message => message.ruleId === rule && message.severity === 2).length;
}

test('типы и интерфейсы объявляются только в *.types.ts', async () => {
  const rule = 'kit/types-file-only';
  const code = "interface Row { id: number }\nexport type Status = 'draft' | 'done';";
  assert.equal(await count(code, rule, 'src/app.service.ts'), 2);
  for (const file of ['src/app.types.ts', 'src/global.d.ts', 'src/app.spec.ts', 'libs/api-interfaces/src/row.ts']) {
    assert.equal(await count(code, rule, file), 0, file);
  }
});

test('расширение чужих типов через declare допустимо вне *.types.ts', async () => {
  const code = "declare module 'express' { interface Request { user: string } }\ndeclare global { interface Window { kit: string } }";
  assert.equal(await count(code, 'kit/types-file-only'), 0);
});

test('запрещает реэкспорт вне index.ts во всех формах', async () => {
  const rule = 'kit/no-reexport';
  for (const code of [
    "export { User } from './user';",
    "export type { User } from './user';",
    "export * from './user';",
    "export * as users from './user';",
    "import { startOfDay } from './date';\nexport { startOfDay };",
    "import type { User } from './user';\nexport type { User as Member };",
    "import config from './config';\nexport default config;",
  ]) assert.equal(await count(code, rule), 1, code);
});

test('свои экспорты и баррели реэкспортом не считаются', async () => {
  const rule = 'kit/no-reexport';
  assert.equal(await count("import { base } from './base';\nconst own = base;\nexport { own };\nexport default own;\nexport const next = own;", rule), 0);
  for (const file of ['src/index.ts', 'src/public-api.ts']) {
    assert.equal(await count("export * from './user';", rule, file), 0, file);
  }
});

test('запрещает ручной разбор и сборку дат', async () => {
  const rule = 'kit/no-manual-date';
  for (const code of [
    'date.toISOString().slice(0, 10);',
    "date.toISOString().split('.');",
    'date.toISOString().substring(0, 4);',
    "value.split('T');",
    'date.getDate();',
    'date.getMonth();',
    'date.getUTCFullYear();',
    "String(day).padStart(2, '0');",
  ]) assert.equal(await count(code, rule), 1, code);
});

test('передача даты целиком и хелперы дат допустимы', async () => {
  const rule = 'kit/no-manual-date';
  assert.equal(await count("date.toISOString(); value.split(','); code.padStart(6, '0'); form.getDate(field);", rule), 0);
  for (const file of ['src/shared/dates/format.ts', 'src/helpers/calendar-date/to-date.ts', 'src/date-common/ru.ts']) {
    assert.equal(await count('date.getMonth();', rule, file), 0, file);
  }
});

test('запрещает привязку строк списка к индексу', async () => {
  const rule = 'kit/no-template-index';
  for (const code of [
    '@for (row of rows(); track $index) { <span></span> }',
    '<input [formField]="form.rows()[$index].name" />',
    '@for (row of rows(); track row.id; let i = $index) { <input [formField]="rowsForm[i].name" /> }',
    '<div [formGroupName]="index"></div>',
  ]) assert.equal(await count(code, rule, 'src/app.html'), 1, code);
  const code = '@for (row of rows(); track row.id; let i = $index) { <input [formField]="rowForm(row.id)" [value]="i" /> }';
  assert.equal(await count(code, rule, 'src/app.html'), 0);
});

test('ограничивает число [class.*] на элементе', async () => {
  const rule = 'kit/max-class-bindings';
  const bindings = names => names.map(name => `[class.${name}]="flag"`).join(' ');
  assert.equal(await count(`<div ${bindings(['a', 'b', 'c', 'd'])}></div>`, rule, 'src/app.html'), 1);
  assert.equal(await count(`<ng-template><p ${bindings(['a', 'b', 'c', 'd'])}></p></ng-template>`, rule, 'src/app.html'), 1);
  assert.equal(await count(`<div class="x" [class]="all" [id]="id" ${bindings(['a', 'b', 'c'])}></div>`, rule, 'src/app.html'), 0);
});

test('сложность шаблона — ошибка, а не предупреждение', async () => {
  const condition = '<div [hidden]="a && b || c && d || e && f"></div>';
  assert.equal(await count(condition, '@angular-eslint/template/conditional-complexity', 'src/app.html'), 1);
  const branches = '@if (a) {} @if (b) {} @if (c) {} @if (d) {} @if (e) {}';
  assert.equal(await count(branches, '@angular-eslint/template/cyclomatic-complexity', 'src/app.html'), 1);
});

test('индекс под любым именем и через .at() тоже считается', async () => {
  const rule = 'kit/no-template-index';
  for (const code of [
    '@for (row of rows(); track row.id; let idx = $index) { <input [formField]="f[idx]" /> }',
    '<tr *ngFor="let row of rows; let position = index" [formGroupName]="position"></tr>',
    '<input [formControl]="controls.at(i)" />',
    '<div [formGroup]="rows.at($index)"></div>',
  ]) assert.equal(await count(code, rule, 'src/app.html'), 1, code);
});

test('структурная директива не удваивает замечание о классах', async () => {
  const code = '<div *ngIf="x" [class.a]="f" [class.b]="f" [class.c]="f" [class.d]="f"></div>';
  assert.equal(await count(code, 'kit/max-class-bindings', 'src/app.html'), 1);
});

test('обычный namespace не освобождает типы от *.types.ts', async () => {
  assert.equal(await count('namespace Kit { export interface Row { id: number } }', 'kit/types-file-only'), 1);
});

test('миллисекунды, секунды и шаблонная строка T — тоже ручная работа с датой', async () => {
  for (const code of ['date.getUTCSeconds();', 'date.getUTCMilliseconds();', 'value.split(`T`);']) {
    assert.equal(await count(code, 'kit/no-manual-date'), 1, code);
  }
});

test('хелперы и pipe дат разрешены, компоненты date-* — нет', async () => {
  const rule = 'kit/no-manual-date';
  for (const file of ['src/date.helpers.ts', 'src/app/format-date.pipe.ts']) {
    assert.equal(await count('date.getMonth();', rule, file), 0, file);
  }
  assert.equal(await count('date.getMonth();', rule, 'src/date-picker/picker.component.ts'), 1);
});

test('integration-spec — тоже тест, новые правила его не проверяют', async () => {
  const code = 'interface Row { id: number }\ndate.getMonth();';
  for (const rule of ['kit/types-file-only', 'kit/no-manual-date']) {
    assert.equal(await count(code, rule, 'src/row.repository.integration-spec.ts'), 0, rule);
  }
});

test('год, часы, минуты и секунды по локальной зоне — тоже ручная работа с датой', async () => {
  for (const code of ['new Date().getFullYear();', 'date.getHours();', 'date.getMinutes();', 'date.getSeconds();']) {
    assert.equal(await count(code, 'kit/no-manual-date'), 1, code);
  }
});

test('$index внутри выражения track тоже запрещён', async () => {
  const rule = 'kit/no-template-index';
  for (const track of ['row.id ?? $index', 'row.id || $index', "row.name + '-' + $index", 'key(row, $index)']) {
    const code = `@for (row of rows(); track ${track}) { <span></span> }`;
    assert.equal(await count(code, rule, 'src/app.html'), 1, code);
  }
  const code = '@for (row of rows(); track row.$indexKey) { <span></span> }';
  assert.equal(await count(code, rule, 'src/app.html'), 0, code);
});

const SWITCH_RULE = 'kit/prefer-switch';

test('ветвление по значениям одного поля пишется через switch', async () => {
  const cases = [
    "function f(s) { if (s === 'a') { return 1; } else if (s === 'b') { return 2; } return 0; }",
    'function f({ status }) { if (status === Status.Forbidden) return 1; if (status === Status.Unauthorized) return 2; return 0; }',
    "function f(x) { if (x.kind === KIND_A || x.kind === KIND_B) throw new Error('a'); if (x.kind === -1) return; go(); }",
    "function f(list) { for (const x of list) { if (x.code === 1) continue; if (2 === x.code) break; } }",
  ];
  for (const code of cases) assert.equal(await count(code, SWITCH_RULE), 1, code);
});

test('проверки условий остаются на if', async () => {
  const cases = [
    "function f(s) { if (s === 'a') return 1; return 0; }",
    "function f(a, b) { if (a === 'x') return 1; if (b === 'y') return 2; return 0; }",
    "function f(s, ok) { if (s === 'a' && ok) return 1; if (s === 'b') return 2; return 0; }",
    "function f(n) { if (n > 10) return 1; if (n === 0) return 2; return 0; }",
    "function f(s) { if (s !== 'a') return 1; if (s !== 'b') return 2; return 0; }",
    'function f(a, b, c) { if (a === b) return 1; if (a === c) return 2; return 0; }',
    'function f(a) { if (a === null) return 1; if (a === undefined) return 2; return 0; }',
    "function f(a) { if (typeof a === 'string') return 1; if (typeof a === 'number') return 2; return 0; }",
    "function f(a) { if (read(a) === 'x') return 1; if (read(a) === 'y') return 2; return 0; }",
    "function f(s) { if (s === 'a') log(1); if (s === 'b') log(2); }",
    "function f(s) { if (s === 'a') return 1; prepare(); if (s === 'b') return 2; return 0; }",
    "function f(s, ok) { if (s === 'a') return 1; else if (ok) return 2; return 0; }",
  ];
  for (const code of cases) assert.equal(await count(code, SWITCH_RULE), 0, code);
});
