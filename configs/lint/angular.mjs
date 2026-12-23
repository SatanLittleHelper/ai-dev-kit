import { load } from './resolve.mjs';
import plugin from './plugin.mjs';
import { withIgnores } from './with-ignores.mjs';

export function angular(root, options) {
  const angular = load(root, 'angular-eslint');
  return withIgnores([{
    files: ['**/*.ts'],
    ignores: ['**/*.spec.ts', '**/*.test.ts', '**/*.stories.ts', '**/*.e2e-spec.ts', '**/*.integration-spec.ts'],
    plugins: { kit: plugin },
    rules: { 'kit/signal-io': 'error', 'kit/external-component-files': 'error' },
  }, {
    files: ['**/*.html'],
    languageOptions: { parser: angular.templateParser },
    plugins: { '@angular-eslint/template': angular.templatePlugin, kit: plugin },
    rules: {
      '@angular-eslint/template/alt-text': 'error',
      '@angular-eslint/template/conditional-complexity': ['error', { maxComplexity: 4 }],
      '@angular-eslint/template/cyclomatic-complexity': ['error', { maxComplexity: 4 }],
      'kit/no-template-index': 'error',
      'kit/max-class-bindings': 'error',
    },
  }], options?.ignores);
}
