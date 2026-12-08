import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = new URL('./merge-opencode-config.js', import.meta.url).pathname;
const run = (file, ...rest) => spawnSync('node', [SCRIPT, file, ...rest], { encoding: 'utf8' });
const fresh = (content) => {
  const file = join(mkdtempSync(join(tmpdir(), 'oc-cfg-')), 'opencode.jsonc');
  if (content !== undefined) writeFileSync(file, content);
  return file;
};
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));

test('OC1: создаёт конфиг с источником скиллов и командами', () => {
  const file = fresh();
  assert.equal(run(file).status, 0);
  const cfg = read(file);
  assert.ok(cfg.skills.includes('./.claude/ai-dev-kit/plugins/kit/skills'));
  assert.ok(cfg.commands['pr-dashboard'] && cfg.commands.roadmap);
  assert.deepEqual(cfg.plugins, ['./.claude/ai-dev-kit/mods/pr-flow-opencode', './.claude/ai-dev-kit/mods/jira-guard-opencode', './.claude/ai-dev-kit/mods/flow-guard-opencode'], 'без --buttons подключается только pr-flow');
});

test('OC2: повтор идемпотентен и не дублирует записи', () => {
  const file = fresh();
  run(file, '--buttons');
  const before = read(file);
  run(file, '--buttons');
  const after = read(file);
  assert.deepEqual(before, after);
  assert.equal(after.plugins.filter((p) => p === './.claude/ai-dev-kit/mods/quick-actions-opencode').length, 1);
});

test('OC3: существующие значения пользователя сохраняются, чужие ключи не затираются', () => {
  const file = fresh('{\n  "$schema": "https://opencode.ai/config.json",\n  "model": "local/qwen",\n  "skills": ["./mine"],\n  "commands": { "roadmap": { "template": "custom" } }\n}\n');
  assert.equal(run(file).status, 0);
  const cfg = read(file);
  assert.equal(cfg.model, 'local/qwen');
  assert.ok(cfg.skills.includes('./mine') && cfg.skills.includes('./.claude/ai-dev-kit/plugins/kit/skills'));
  assert.equal(cfg.commands.roadmap.template, 'custom', 'свою команду не перезаписываем');
  assert.ok(cfg.commands['pr-dashboard'], 'недостающую команду добавляем');
});

test('OC4: читает JSONC с комментариями и не трогает битый файл', () => {
  const ok = fresh('// leading\n{ /* block */ "model": "a" }');
  assert.equal(run(ok).status, 0);
  assert.ok(read(ok).skills);
  const broken = fresh('{ this is not json ');
  const res = run(broken);
  assert.notEqual(res.status, 0);
  assert.equal(readFileSync(broken, 'utf8'), '{ this is not json ', 'битый конфиг остаётся как был');
});

test('OC5: --kit-path переопределяет путь подмодуля', () => {
  const file = fresh();
  run(file, '--kit-path', 'vendor/kit');
  assert.ok(read(file).skills.includes('./vendor/kit/plugins/kit/skills'));
});

test('OC6: принимает JSONC с хвостовыми запятыми (Prettier trailingComma: all)', () => {
  // Prettier форматтирует .jsonc в проектах с trailingComma: "all" — парсер обязан
  // это переживать, иначе повторный запуск установщика считает валидный конфиг битым.
  const file = fresh('{\n  "model": "a",\n  "skills": ["./mine",],\n  "commands": {\n    "roadmap": { "template": "custom", },\n  },\n}\n');
  assert.equal(run(file, '--kit-path', 'vendor/kit').status, 0);
  const cfg = read(file);
  assert.ok(cfg.skills.includes('./mine'));
  assert.ok(cfg.skills.includes('./vendor/kit/plugins/kit/skills'));
  assert.equal(cfg.commands.roadmap.template, 'custom', 'своя команда сохранена');
  assert.ok(cfg.commands['pr-dashboard'], 'недостающая команда добавлена');
});

test('OC7: запятая внутри строки не вырезается, значения не портятся', () => {
  const file = fresh('{\n  "commands": { "x": { "template": "a, } b" } }\n}\n');
  assert.equal(run(file).status, 0);
  assert.equal(read(file).commands.x.template, 'a, } b');
});
