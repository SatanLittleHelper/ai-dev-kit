import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('../..', import.meta.url).pathname;

test('J1: хук отклоняет вызов и называет существующий CLI кита', () => {
  const out = execFileSync('node', [join(ROOT, 'rules/hooks/jira-guard.js')], { input: '{}', encoding: 'utf8' });
  const { hookSpecificOutput: result } = JSON.parse(out);
  assert.equal(result.hookEventName, 'PreToolUse');
  assert.equal(result.permissionDecision, 'deny');
  const cli = join(ROOT, 'plugins/kit/tools/jira/cli/main.mts');
  assert.ok(existsSync(cli));
  assert.ok(result.permissionDecisionReason.includes(cli));
});
