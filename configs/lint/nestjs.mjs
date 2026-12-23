import plugin from './plugin.mjs';
import { withIgnores } from './with-ignores.mjs';

export function nestjs(_root, options) {
  return withIgnores([{
    files: ['**/*.ts'],
    ignores: ['**/*.spec.ts', '**/*.test.ts', '**/*.stories.ts', '**/*.e2e-spec.ts', '**/*.integration-spec.ts'],
    plugins: { kit: plugin },
    rules: { 'kit/no-raw-cron': 'error' },
  }], options?.ignores);
}
