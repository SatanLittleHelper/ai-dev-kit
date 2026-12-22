import { matchesGlob } from 'node:path';

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const PLUGIN_TEST_FILE = /\.test\.tsx?$/;
const MANIFEST = '/.claude-plugin/plugin.json';
const REGISTRY = 'node plugins/kit/tools/kit/cli/main.mts registry validate';
const NODE_TEST = /^node --test( '[^']+')+$/;
// shell и defaults запрещены целиком: своя оболочка может не уронить шаг или не выполнить команду.
const WEAKENING = /^\s*(- )?(if|continue-on-error|shell|defaults|working-directory):/m;

function runCommands(workflow) {
  const lines = workflow.split('\n');
  const commands = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^(\s*(?:- )?)run:\s*(.*)$/);
    if (!match) continue;
    const [, prefix, value] = match;
    const block = /^[|>]/.test(value);
    // Без `|` и `>` следующие строки с большим отступом тоже входят в команду.
    const body = block ? [] : [value.trim()];
    while (i + 1 < lines.length && (!lines[i + 1].trim() || lines[i + 1].search(/\S/) > prefix.length)) {
      i += 1;
      if (lines[i].trim()) body.push(lines[i].trim());
    }
    // Скрипт из нескольких строк остаётся одной командой и не совпадает с проверкой:
    // соседняя строка могла бы её отключить.
    commands.push(body.join(value.startsWith('|') ? '\n' : ' '));
  }
  return commands;
}

export function findGaps({ workflow, files }) {
  const commands = runCommands(workflow);
  const gaps = WEAKENING.test(workflow) ? ['в workflow есть if, continue-on-error, shell, defaults или working-directory'] : [];
  const globs = commands
    .filter((command) => NODE_TEST.test(command))
    .flatMap((command) => [...command.matchAll(/'([^']+)'/g)].map((match) => match[1]));
  const testFiles = files.filter((file) => TEST_FILE.test(file));
  const covered = new Set();
  const need = (command) => {
    const found = commands.includes(command);
    if (!found) gaps.push(`нет шага: ${command}`);
    return found;
  };

  need(REGISTRY);
  need('claude plugin validate .');
  for (const manifest of files.filter((file) => file.endsWith(MANIFEST))) {
    const dir = manifest.slice(0, -MANIFEST.length);
    need(`claude plugin validate ${dir}`);
    const pluginTests = testFiles.filter(
      (file) => file.startsWith(`${dir}/`) && PLUGIN_TEST_FILE.test(file),
    );
    if (pluginTests.length && need(`claude plugin test ${dir}`)) {
      pluginTests.forEach((file) => covered.add(file));
    }
  }
  for (const file of testFiles) {
    if (!covered.has(file) && !globs.some((glob) => matchesGlob(file, glob))) {
      gaps.push(`тест не запускается в CI: ${file}`);
    }
  }
  return gaps;
}
