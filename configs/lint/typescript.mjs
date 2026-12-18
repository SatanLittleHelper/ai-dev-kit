import { load } from './resolve.mjs';
import plugin from './plugin.mjs';

export function typescript(root) {
  const { version } = load(root, 'eslint/package.json');
  if (!/^9\./.test(version)) throw new Error(`В проекте ${root} установлен ESLint ${version}; установите: npm install -D eslint@9`);
  const tseslint = load(root, 'typescript-eslint');
  return [{
    files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
    ignores: ['**/*.spec.ts', '**/*.test.ts', '**/*.stories.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin, kit: plugin },
    rules: {
      'prefer-const': 'error',
      'kit/max-params': 'error',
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
    files: ['**/*.constants.ts'],
    ignores: ['**/*.spec.ts', '**/*.test.ts', '**/*.stories.ts'],
    rules: { 'kit/constants-only': 'error' },
  }];
}
