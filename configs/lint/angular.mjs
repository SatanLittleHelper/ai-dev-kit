import { load } from './resolve.mjs';
import plugin from './plugin.mjs';
import { withIgnores } from './with-ignores.mjs';

export function angular(root, options) {
  const angular = load(root, 'angular-eslint');
  return withIgnores([{
    files: ['**/*.ts'],
    ignores: ['**/*.spec.ts', '**/*.test.ts', '**/*.stories.ts', '**/*.e2e-spec.ts'],
    plugins: { kit: plugin },
    rules: { 'kit/signal-io': 'error', 'kit/external-component-files': 'error' },
  }, {
    files: ['**/*.html'],
    languageOptions: { parser: angular.templateParser },
    plugins: { '@angular-eslint/template': angular.templatePlugin },
    rules: { '@angular-eslint/template/alt-text': 'error' },
  }], options?.ignores);
}
