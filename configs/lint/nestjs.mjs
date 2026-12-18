import plugin from './plugin.mjs';

export function nestjs() {
  return [{
    files: ['**/*.ts'],
    ignores: ['**/*.spec.ts', '**/*.test.ts', '**/*.stories.ts'],
    plugins: { kit: plugin },
    rules: { 'kit/no-raw-cron': 'error' },
  }];
}
