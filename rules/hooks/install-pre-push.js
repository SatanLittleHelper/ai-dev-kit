#!/usr/bin/env node
'use strict';
// Идемпотентно вписывает маркерный блок flow-guard в git-хук pre-push, не затирая чужую логику.
// Usage: install-pre-push.js <файл pre-push> <файл с блоком>

const fs = require('fs');
const path = require('path');

const [, , target, blockFile, ...flags] = process.argv;
if (!target || !blockFile) {
  console.error('Usage: install-pre-push.js <pre-push file> <block file> [--husky]');
  process.exit(1);
}

const START = '# >>> ai-dev-kit flow-guard >>>';
const END = '# <<< ai-dev-kit flow-guard <<<';
const block = fs.readFileSync(blockFile, 'utf8').trimEnd();

// Husky: каталог .husky/_ создаёт husky на npm install, поэтому после блока вызываем заглушку h, если она есть,
// иначе проверки проекта из .husky/pre-push не запустятся. Без husky строка — no-op.
// --husky: target — пользовательский .husky/pre-push (его сам запускает husky через h), хвост с h не нужен,
// а файл без shebang считается sh-скриптом (так пишет husky 9).
const husky = flags.includes('--husky');
const huskyTail = husky ? '' : 'if [ -f "$(dirname "$0")/h" ]; then\n  . "$(dirname "$0")/h"\nfi';

if (!fs.existsSync(target)) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `#!/usr/bin/env ${husky ? 'sh' : 'bash'}\n${block}\n${huskyTail ? `${huskyTail}\n` : ''}`);
  fs.chmodSync(target, 0o755);
  console.log(`-- created ${target} with the flow-guard block`);
  process.exit(0);
}

const text = fs.readFileSync(target, 'utf8');
const start = text.indexOf(START);
const end = text.indexOf(END);

if (start !== -1 && end > start) {
  let rest = text.slice(end + END.length);
  // Хук, который мы создали старой версией: после блока ничего нет, значит вызова h тоже нет. Чужие хвосты не трогаем.
  if (huskyTail && rest.trim() === '') rest = `\n${huskyTail}\n`;
  const next = text.slice(0, start) + block + rest;
  if (next === text) {
    console.log(`-- flow-guard block already up to date in ${target}, skipping`);
  } else {
    fs.writeFileSync(target, next);
    console.log(`-- updated the flow-guard block in ${target}`);
  }
  process.exit(0);
}

if (start !== -1) {
  console.error(`-- skipped ${target}: the flow-guard block has no closing marker, fix it manually`);
  process.exit(0);
}

const lines = text.split('\n');
if (husky && !lines[0].startsWith('#!')) {
  fs.writeFileSync(target, `${block}\n${text}`);
  console.log(`-- added the flow-guard block to ${target}`);
  process.exit(0);
}
if (!/^#!.*\b(?:ba|z|da|k)?sh\b/.test(lines[0])) {
  console.error(`-- skipped ${target}: not a shell script, add the flow-guard check to it manually`);
  process.exit(0);
}

lines.splice(1, 0, block);
fs.writeFileSync(target, lines.join('\n'));
console.log(`-- added the flow-guard block to ${target}`);
