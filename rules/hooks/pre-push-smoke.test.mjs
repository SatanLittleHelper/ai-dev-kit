import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const kit = fileURLToPath(new URL('../..', import.meta.url));

function repo(spec) {
  const dir = mkdtempSync(join(tmpdir(), 'pre-push-smoke-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  mkdirSync(join(dir, '.shared-rules/configs'), { recursive: true });
  cpSync(join(kit, 'configs/smoke.mjs'), join(dir, '.shared-rules/configs/smoke.mjs'));
  mkdirSync(join(dir, '.claude'));
  writeFileSync(join(dir, '.claude/dev-conventions.json'), JSON.stringify({ testing: { smoke: { specs: ['e2e/*.spec.ts'] } } }));
  mkdirSync(join(dir, 'e2e'));
  writeFileSync(join(dir, 'e2e/a.spec.ts'), spec);
  spawnSync('bash', [join(kit, 'rules/hooks/install-pre-push.sh')], { cwd: dir });
  return dir;
}
const push = (cwd) => spawnSync('bash', [join(cwd, '.git/hooks/pre-push')], { cwd, encoding: 'utf8', input: '' });

test('U7: push отклоняется, пока в спеке нет @smoke', () => {
  const result = push(repo("test('a', async () => {})\n"));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /e2e\/a\.spec\.ts/);
});

test('U8: спек с тегом не мешает push', () => {
  const result = push(repo("test('a', { tag: '@smoke' }, async () => {})\n"));
  assert.equal(result.status, 0, result.stderr);
});
