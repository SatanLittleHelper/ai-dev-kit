import { existsSync, globSync, readFileSync } from 'node:fs';
import { join, matchesGlob } from 'node:path';

const CONFIG_FILES = ['.claude/dev-conventions.json', '.claude/dev-conventions.local.json'];
const SMOKE_TAG = /\btag:\s*(?:\[[^\]]*)?['"`]@smoke\b/;

const readJson = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});

const smoke = CONFIG_FILES.map((file) => readJson(join(process.cwd(), file)).testing?.smoke)
  .filter(Boolean)
  .reduce((merged, part) => ({ ...merged, ...part }), null);

if (smoke) {
  const unmatched = [];
  const untagged = [];

  for (const pattern of smoke.specs) {
    const files = globSync(pattern).filter((file) => !(smoke.exclude ?? []).some((skipped) => matchesGlob(file, skipped)));

    if (files.length === 0) {
      unmatched.push(pattern);
    }

    untagged.push(...files.filter((file) => !SMOKE_TAG.test(readFileSync(file, 'utf8'))));
  }

  if (unmatched.length > 0) {
    console.log(`testing.smoke.specs не нашёл файлов: ${unmatched.join(', ')}`);
    process.exitCode = 3;
  }

  if (untagged.length > 0) {
    console.log(`Нет ни одного теста с тегом @smoke:\n${untagged.sort().join('\n')}`);
    process.exitCode = 3;
  }
}
