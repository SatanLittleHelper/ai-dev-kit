import { load } from './resolve.mjs';
import { checkEslintVersion } from './eslint-version.mjs';
import plugin from './plugin.mjs';
import { withIgnores } from './with-ignores.mjs';

const TS_FILES = ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'];
const TEST_FILES = ['**/*.spec.ts', '**/*.test.ts', '**/*.stories.ts', '**/*.e2e-spec.ts', '**/*.integration-spec.ts'];
const DATE_HELPERS = ['**/date/**', '**/dates/**', '**/date-common/**', '**/*-date/**', '**/*-dates/**', '**/*date*.helpers.ts', '**/*date*.pipe.ts'];

export function typescript(root, options) {
  const { version } = load(root, 'eslint/package.json');
  checkEslintVersion(root, version);
  const tseslint = load(root, 'typescript-eslint');
  return withIgnores([{
    files: TS_FILES,
    ignores: TEST_FILES,
    languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin, kit: plugin },
    rules: {
      'prefer-const': 'error',
      'kit/max-params': 'error',
      'kit/prefer-switch': 'error',
      'kit/no-object-intersection': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-definitions': ['error', 'interface'],
      '@typescript-eslint/naming-convention': ['error', {
        selector: ['interface', 'typeAlias'], format: null, custom: { regex: 'Interface$', match: false },
      }],
      '@typescript-eslint/ban-ts-comment': ['error', {
        'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true,
      }],
    },
  }, {
    files: TS_FILES,
    ignores: [...TEST_FILES, '**/*.types.ts', '**/*.d.ts', '**/api-interfaces/**'],
    rules: { 'kit/types-file-only': 'error' },
  }, {
    files: TS_FILES,
    ignores: [...TEST_FILES, '**/index.ts', '**/public-api.ts'],
    rules: { 'kit/no-reexport': 'error' },
  }, {
    files: TS_FILES,
    ignores: [...TEST_FILES, ...DATE_HELPERS],
    rules: { 'kit/no-manual-date': 'error' },
  }, {
    files: ['**/*.constants.ts'],
    ignores: TEST_FILES,
    rules: { 'kit/constants-only': 'error' },
  }], options?.ignores);
}
