import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = new URL('./install-pre-push.sh', import.meta.url).pathname;
const START = '# >>> ai-dev-kit flow-guard >>>';

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'pre-push-install-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}
const install = (cwd) => spawnSync('bash', [SCRIPT], { cwd, encoding: 'utf8' });
const hookPath = (dir) => join(dir, '.git', 'hooks', 'pre-push');
const count = (text, needle) => text.split(needle).length - 1;

test('E1 хуки I1: установка в репозиторий без pre-push', () => {
  const dir = repo();
  const result = install(dir);
  assert.equal(result.status, 0, result.stderr);
  const text = readFileSync(hookPath(dir), 'utf8');
  assert.ok(text.startsWith('#!/usr/bin/env bash\n'));
  assert.ok(text.includes(START));
  assert.ok((statSync(hookPath(dir)).mode & 0o111) !== 0);
});

test('E1 хуки I2: повторная установка идемпотентна и обновляет устаревший блок', () => {
  const dir = repo();
  assert.equal(install(dir).status, 0);
  assert.equal(install(dir).status, 0);
  assert.equal(count(readFileSync(hookPath(dir), 'utf8'), START), 1);

  writeFileSync(hookPath(dir), readFileSync(hookPath(dir), 'utf8').replace('guard push', 'OLD-CONTENT'));
  assert.equal(install(dir).status, 0);
  const text = readFileSync(hookPath(dir), 'utf8');
  assert.equal(count(text, START), 1);
  assert.ok(text.includes('guard push'));
  assert.ok(!text.includes('OLD-CONTENT'));
});

test('E1 хуки I3: чужой хук сохраняется', () => {
  const dir = repo();
  mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
  writeFileSync(hookPath(dir), '#!/bin/bash\necho custom\n');
  chmodSync(hookPath(dir), 0o755);

  assert.equal(install(dir).status, 0);
  const text = readFileSync(hookPath(dir), 'utf8');
  assert.equal(text.split('\n')[0], '#!/bin/bash');
  assert.ok(text.includes('echo custom'));
  assert.ok(text.indexOf(START) < text.indexOf('echo custom'));
});

test('E1 хуки I3: чужая логика получает те же данные из stdin', () => {
  const dir = repo();
  mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
  writeFileSync(hookPath(dir), '#!/bin/bash\ncat > "$(dirname "$0")/seen.txt"\n');
  chmodSync(hookPath(dir), 0o755);
  assert.equal(install(dir).status, 0);

  const line = 'refs/heads/x 1111111111111111111111111111111111111111 refs/heads/x 0000000000000000000000000000000000000000';
  for (const input of [`${line}\n`, `${line}\n\n\n`, '']) {
    const run = spawnSync('bash', [hookPath(dir)], { cwd: dir, input, encoding: 'utf8' });

    assert.equal(run.status, 0, run.stderr);
    assert.equal(readFileSync(join(dir, '.git', 'hooks', 'seen.txt'), 'utf8'), input);
  }

  // Временный файл создать нельзя: stdin остаётся нетронутым, проверка пропускается.
  const noTemp = spawnSync('bash', [hookPath(dir)], { cwd: dir, input: `${line}\n`, encoding: 'utf8', env: { ...process.env, TMPDIR: '/nonexistent-dir' } });
  assert.equal(noTemp.status, 0, noTemp.stderr);
  assert.equal(readFileSync(join(dir, '.git', 'hooks', 'seen.txt'), 'utf8'), `${line}\n`);
});

test('E1 хуки I4: хук не на shell не трогается', () => {
  const dir = repo();
  mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
  const original = '#!/usr/bin/env node\nconsole.log("x")\n';
  writeFileSync(hookPath(dir), original);

  const result = install(dir);
  assert.equal(result.status, 0);
  assert.match(result.stderr, /not a shell script/);
  assert.equal(readFileSync(hookPath(dir), 'utf8'), original);
});

test('E1 хуки I5: учитывается core.hooksPath', () => {
  const dir = repo();
  spawnSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: dir });

  assert.equal(install(dir).status, 0);
  assert.ok(existsSync(join(dir, '.githooks', 'pre-push')));
  assert.equal(existsSync(hookPath(dir)), false);
});

const husky = (dir) => {
  spawnSync('git', ['config', 'core.hooksPath', '.husky/_'], { cwd: dir });
  return join(dir, '.husky');
};

test('E1 хуки I6: с husky блок идёт в .husky/pre-push, а не в генерируемый .husky/_', () => {
  const dir = repo();
  const h = husky(dir);
  assert.equal(install(dir).status, 0);

  const text = readFileSync(join(h, 'pre-push'), 'utf8');
  assert.ok(text.startsWith('#!/usr/bin/env sh\n'));
  assert.ok(text.includes(START));
  assert.ok(!text.includes('/h"'));
  assert.equal(existsSync(join(h, '_', 'pre-push')), false);
});

test('E1 хуки I6: husky-хук проекта без shebang сохраняется, блок идёт перед ним, повтор идемпотентен', () => {
  const dir = repo();
  const h = husky(dir);
  mkdirSync(h, { recursive: true });
  writeFileSync(join(h, 'pre-push'), 'npm test\n');

  assert.equal(install(dir).status, 0);
  const text = readFileSync(join(h, 'pre-push'), 'utf8');
  assert.ok(text.endsWith('npm test\n'));
  assert.ok(text.indexOf(START) < text.indexOf('npm test'));

  assert.equal(install(dir).status, 0);
  assert.equal(readFileSync(join(h, 'pre-push'), 'utf8'), text);
});

test('E1 хуки I6: husky-хук проекта с shebang сохраняется', () => {
  const dir = repo();
  const h = husky(dir);
  mkdirSync(h, { recursive: true });
  writeFileSync(join(h, 'pre-push'), '#!/usr/bin/env sh\nnpm run lint\n');

  assert.equal(install(dir).status, 0);
  const text = readFileSync(join(h, 'pre-push'), 'utf8');
  assert.equal(text.split('\n')[0], '#!/usr/bin/env sh');
  assert.ok(text.includes('npm run lint'));
  assert.equal(count(text, START), 1);
});

test('E1 хуки I6: без h новый хук завершается успешно', () => {
  const dir = repo();
  assert.equal(install(dir).status, 0);
  const run = spawnSync('bash', [hookPath(dir)], { cwd: dir, input: '', encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

test('E1 хуки I7: обычный хук старой версии (только блок) дополняется вызовом h, чужой хвост не трогается', () => {
  const dir = repo();
  assert.equal(install(dir).status, 0);
  const hook = hookPath(dir);
  const [block] = readFileSync(hook, 'utf8').split(/(?<=# <<< ai-dev-kit flow-guard <<<)\n/);

  writeFileSync(hook, `${block}\n`);
  assert.equal(install(dir).status, 0);
  const fixed = readFileSync(hook, 'utf8');
  assert.ok(fixed.includes('/h"'));
  assert.equal(install(dir).status, 0);
  assert.equal(readFileSync(hook, 'utf8'), fixed);

  writeFileSync(hook, `${block}\necho custom-tail\n`);
  assert.equal(install(dir).status, 0);
  assert.ok(!readFileSync(hook, 'utf8').includes('/h"'));
});
