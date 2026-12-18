import { load } from './resolve.mjs';
import { withIgnores } from './with-ignores.mjs';

export function nx(root, options) {
  return withIgnores([{ files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'], plugins: { '@nx': load(root, '@nx/eslint-plugin') } }], options?.ignores);
}
