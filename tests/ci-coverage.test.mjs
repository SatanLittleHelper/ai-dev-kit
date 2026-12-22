import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findGaps } from './support/ci-coverage.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const REGISTRY = 'node plugins/kit/tools/kit/cli/main.mts registry validate';

const workflow = `jobs:
  test:
    steps:
      - name: Тесты
        run: >-
          node --test
          'tests/*.test.mjs'
      - run: ${REGISTRY}
      - run: claude plugin test plugins/kit
      - run: claude plugin validate .
      - run: claude plugin validate plugins/kit
`;

const files = [
  'tests/a.test.mjs',
  'plugins/kit/.claude-plugin/plugin.json',
  'plugins/kit/hooks/register.test.ts',
];

const gaps = (change = {}) => findGaps({ workflow, files, ...change });
const newPlugin = 'mods/new/.claude-plugin/plugin.json';

test('U1: в репозитории нет проверок, которые CI не запускает', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  const real = readFileSync(join(ROOT, '.github/workflows/test.yml'), 'utf8');
  assert.deepEqual(findGaps({ workflow: real, files: tracked.split('\0').filter(Boolean) }), []);
});

test('U2: непокрытый тестовый файл называется пропуском', () => {
  assert.deepEqual(gaps(), []);
  for (const file of ['scripts/a.test.mjs', 'tools/b.test.ts']) {
    assert.deepEqual(gaps({ files: [...files, file] }), [`тест не запускается в CI: ${file}`]);
  }
});

test('U3: плагину без тестов нужен только validate', () => {
  assert.deepEqual(gaps({ files: [...files, newPlugin] }), ['нет шага: claude plugin validate mods/new']);
});

test('U4: тестам хуков нужен claude plugin test', () => {
  const hookTests = ['mods/new/hooks/register.test.ts', 'mods/new/ui/panel.test.tsx'];
  const validated = `${workflow}      - run: claude plugin validate mods/new\n`;
  const tracked = [...files, newPlugin, ...hookTests];
  assert.deepEqual(gaps({ workflow: validated, files: tracked }), [
    'нет шага: claude plugin test mods/new',
    ...hookTests.map((file) => `тест не запускается в CI: ${file}`),
  ]);
  const covered = `${validated}      - run: claude plugin test mods/new\n`;
  assert.deepEqual(gaps({ workflow: covered, files: tracked }), []);
  const foreign = 'mods/new/hooks/x.test.mts';
  assert.deepEqual(gaps({ workflow: covered, files: [...tracked, foreign] }), [
    `тест не запускается в CI: ${foreign}`,
  ]);
});

test('U5: убранная из workflow проверка называется пропуском', () => {
  for (const removed of ["'tests/*.test.mjs'", REGISTRY, 'claude plugin validate .\n']) {
    assert.notDeepEqual(gaps({ workflow: workflow.replace(removed, '') }), [], removed);
  }
});

test('U6: отключаемый или нестрогий шаг называется пропуском', () => {
  const weakened = [
    workflow.replace('      - run: claude', '      - if: false\n        run: claude'),
    workflow.replace('      - run: claude', '      - continue-on-error: true\n        run: claude'),
    workflow.replace(REGISTRY, `${REGISTRY} || true`),
    workflow.replace('      - run: claude', '      - shell: bash {0}\n        run: claude'),
    workflow.replace('    steps:', '    defaults:\n      run:\n        shell: bash {0}\n    steps:'),
    workflow.replace("'tests/*.test.mjs'", "'tests/*.test.mjs' || true"),
    workflow.replace('claude plugin validate .\n', 'claude plugin validate .\n          || true\n'),
    workflow.replace('      - run: claude', '      - working-directory: mods\n        run: claude'),
    ...['set +e', 'exit 0'].map((line) => workflow.replace(
      '      - run: claude plugin validate .\n',
      `      - run: |\n          ${line}\n          claude plugin validate .\n`,
    )),
  ];
  for (const text of weakened) {
    assert.notDeepEqual(gaps({ workflow: text }), [], text);
  }
});
