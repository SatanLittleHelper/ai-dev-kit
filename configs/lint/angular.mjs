import { load } from './resolve.mjs';
import plugin from './plugin.mjs';

export function angular(root) {
  const angular = load(root, 'angular-eslint');
  return [{
    files: ['**/*.ts'],
    ignores: ['**/*.spec.ts', '**/*.test.ts', '**/*.stories.ts'],
    plugins: { kit: plugin },
    rules: { 'kit/signal-io': 'error', 'kit/external-component-files': 'error' },
  }, {
    files: ['**/*.html'],
    languageOptions: { parser: angular.templateParser },
    plugins: { '@angular-eslint/template': angular.templatePlugin },
    rules: { '@angular-eslint/template/alt-text': 'error' },
  }];
}
