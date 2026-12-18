import { load } from './resolve.mjs';

export function nx(root) {
  return [{ files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'], plugins: { '@nx': load(root, '@nx/eslint-plugin') } }];
}
